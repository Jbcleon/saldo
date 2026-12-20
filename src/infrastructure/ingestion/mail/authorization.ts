import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

const ENDPOINT = 'https://login.microsoftonline.com/consumers/oauth2/v2.0'
const MAIL = 'https://graph.microsoft.com/Mail.Read'
const SCOPE = `${MAIL} offline_access`
const Configuration = z
  .object({
    clientId: z.string().uuid(),
    clientSecret: z.string().min(16).max(4096),
    callback: z
      .string()
      .url()
      .refine((value) => {
        const u = new URL(value)
        return (
          u.protocol === 'https:' &&
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash &&
          u.pathname === '/fuentes/outlook/retorno'
        )
      }),
  })
  .strict()
export type OutlookConfiguration = z.infer<typeof Configuration>
const Pending = z
  .object({
    state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    verifier: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    createdAt: z.number().int().nonnegative(),
  })
  .strict()
export type PendingOutlookAuthorization = z.infer<typeof Pending>
export type OutlookAuthorization = { accessToken: string; refreshToken: string; expiresAt: number }

/** El adaptador debe vincular el registro a la sesión AAL2 y consumirlo atómicamente una sola vez. */
export interface OutlookGrantStore {
  save(pending: PendingOutlookAuthorization): Promise<void>
  consume(state: string): Promise<PendingOutlookAuthorization | null>
  /** Vault u otro almacén de secretos del servidor; nunca una cookie, caché o respuesta del navegador. */
  persist(authorization: OutlookAuthorization): Promise<void>
}

export class OutlookAuthorizationError extends Error {
  constructor(readonly reason: 'invalid' | 'expired' | 'unavailable' | 'reauthorization' | 'scope') {
    super('No fue posible autorizar la fuente Outlook')
  }
}
const equal = (a: string, b: string) => {
  const left = Buffer.from(a),
    right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Solo devuelve la dirección de consentimiento; state y PKCE permanecen vinculados al servidor. */
export async function beginOutlookAuthorization(
  input: unknown,
  store: Pick<OutlookGrantStore, 'save'>,
  now = Date.now(),
): Promise<string> {
  const config = Configuration.parse(input)
  const pending = Pending.parse({
    state: randomBytes(32).toString('base64url'),
    verifier: randomBytes(32).toString('base64url'),
    createdAt: now,
  })
  await store.save(pending)
  const url = new URL(`${ENDPOINT}/authorize`)
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    redirect_uri: config.callback,
    response_mode: 'form_post',
    scope: SCOPE,
    state: pending.state,
    code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString()
  return url.href
}

const TokenResponse = z.object({
  access_token: z.string().min(1).max(32768),
  refresh_token: z.string().min(1).max(16384).optional(),
  token_type: z.literal('Bearer'),
  scope: z.string().max(2048),
  expires_in: z.number().int().min(60).max(86400),
})
async function redeem(
  config: OutlookConfiguration,
  parameters: Record<string, string>,
  previousRefresh: string | null,
  persist: OutlookGrantStore['persist'],
  send: typeof fetch,
  now: number,
): Promise<void> {
  const response = await send(`${ENDPOINT}/token`, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      ...parameters,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      scope: SCOPE,
    }),
  })
  if (!response.ok)
    throw new OutlookAuthorizationError(
      response.status === 400 || response.status === 401 ? 'reauthorization' : 'unavailable',
    )
  // El endpoint es fijo y la respuesta contiene secretos; no propagar errores de validación ni cuerpos a logs.
  const body = await response.text()
  if (body.length > 65536) throw new OutlookAuthorizationError('invalid')
  let raw: unknown
  try {
    raw = JSON.parse(body)
  } catch {
    throw new OutlookAuthorizationError('invalid')
  }
  const parsed = TokenResponse.safeParse(raw)
  if (!parsed.success) throw new OutlookAuthorizationError('invalid')
  const data = parsed.data,
    scopes = data.scope.split(' ').filter(Boolean)
  if (
    !scopes.some((s) => [MAIL, 'Mail.Read'].includes(s)) ||
    !scopes.every((s) => [MAIL, 'Mail.Read', 'offline_access'].includes(s))
  )
    throw new OutlookAuthorizationError('scope')
  const refreshToken = data.refresh_token ?? previousRefresh
  if (!refreshToken) throw new OutlookAuthorizationError('invalid')
  await persist({ accessToken: data.access_token, refreshToken, expiresAt: now + data.expires_in * 1000 })
}

/** Rechaza state erróneo, intentos repetidos, errores del proveedor y retornos tardíos antes de canjear el código. */
export async function finishOutlookAuthorization(
  input: unknown,
  query: URLSearchParams,
  store: Pick<OutlookGrantStore, 'consume' | 'persist'>,
  send: typeof fetch = fetch,
  now = Date.now(),
): Promise<void> {
  const config = Configuration.parse(input),
    state = query.get('state')
  if (!state || !/^[A-Za-z0-9_-]{43}$/.test(state) || query.getAll('state').length !== 1)
    throw new OutlookAuthorizationError('invalid')
  const pending = Pending.safeParse(await store.consume(state))
  if (!pending.success || !equal(pending.data.state, state)) throw new OutlookAuthorizationError('invalid')
  const age = now - pending.data.createdAt
  if (age < 0 || age > 10 * 60 * 1000) throw new OutlookAuthorizationError('expired')
  const code = query.get('code')
  if (query.has('error') || !code || code.length > 16384 || query.getAll('code').length !== 1)
    throw new OutlookAuthorizationError('invalid')
  await redeem(
    config,
    { grant_type: 'authorization_code', code, redirect_uri: config.callback, code_verifier: pending.data.verifier },
    null,
    (grant) => store.persist(grant),
    send,
    now,
  )
}

/** Se llama bajo el bloqueo exclusivo de la conexión para no perder una rotación concurrente. */
export async function renewOutlookAuthorization(
  input: unknown,
  refresh: string,
  persist: OutlookGrantStore['persist'],
  send: typeof fetch = fetch,
  now = Date.now(),
): Promise<void> {
  const config = Configuration.parse(input)
  if (refresh.length < 1 || refresh.length > 16384) throw new OutlookAuthorizationError('invalid')
  await redeem(config, { grant_type: 'refresh_token', refresh_token: refresh }, refresh, persist, send, now)
}
