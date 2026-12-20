import { z } from 'zod'

const Authorization = z.object({ clientId: z.string().uuid(), refreshToken: z.string().min(1).max(16384) }).strict()
const SCOPE = 'https://graph.microsoft.com/Files.ReadWrite.AppFolder'

/** La nueva autorización se conserva antes de consumir datos; no admite permisos de correo o archivos generales. */
export async function refreshBackupAuthorization(
  input: unknown,
  persist: (refresh: string) => Promise<void>,
  send: typeof fetch = fetch,
): Promise<string> {
  const authorization = Authorization.parse(input)
  const response = await send('https://login.microsoftonline.com/consumers/oauth2/v2.0/token', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: authorization.clientId,
      grant_type: 'refresh_token',
      refresh_token: authorization.refreshToken,
      scope: `${SCOPE} offline_access`,
    }),
  })
  if (!response.ok) throw new Error('No fue posible renovar el acceso de respaldos')
  const data = z
    .object({
      access_token: z.string().min(1).max(32768),
      refresh_token: z.string().min(1).max(16384).optional(),
      token_type: z.literal('Bearer'),
      scope: z.string().max(2048),
      expires_in: z.number().min(600).max(86400),
    })
    .parse(await response.json())
  const scopes = data.scope.split(' ').filter(Boolean)
  if (
    !scopes.some((s) => s === SCOPE || s === 'Files.ReadWrite.AppFolder') ||
    !scopes.every((s) => [SCOPE, 'Files.ReadWrite.AppFolder', 'offline_access'].includes(s))
  )
    throw new Error('La autorización excede los permisos de respaldos')
  if (data.refresh_token) await persist(data.refresh_token)
  return data.access_token
}
