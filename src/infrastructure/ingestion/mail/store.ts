import type { ClientBase } from 'pg'
import { z } from 'zod'
import {
  type OutlookAuthorization,
  OutlookAuthorizationError,
  type OutlookConfiguration,
  type OutlookGrantStore,
  type PendingOutlookAuthorization,
  renewOutlookAuthorization,
} from './authorization'
import type { VerifiedMailSession } from './session'

const Grant = z
  .object({
    accessToken: z.string().min(1).max(32768),
    refreshToken: z.string().min(1).max(16384),
    expiresAt: z.number().int().positive(),
  })
  .strict()
const Pending = z
  .object({
    state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    verifier: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    createdAt: z.number().int().positive(),
  })
  .strict()
const Status = z.object({ connected: z.boolean(), connectedAt: z.string().nullable() }).strict()

/** Solo usa el rol nativo de servidor. mail_api no se expone a PostgREST ni a usuarios authenticated. */
export class PostgresOutlookStore implements OutlookGrantStore {
  constructor(
    private readonly db: Pick<ClientBase, 'query'>,
    private readonly session: VerifiedMailSession,
  ) {}
  private async call(operation: string, input: object = {}): Promise<unknown> {
    try {
      const { rows } = await this.db.query('select mail_api.execute($1::jsonb,$2::text,$3::jsonb) as result', [
        JSON.stringify(this.session),
        operation,
        JSON.stringify(input),
      ])
      if (rows.length !== 1) throw new Error('Missing result')
      return rows[0].result
    } catch {
      // Errores de pg pueden incluir parámetros/SQL: no los entregar a Next ni a la interfaz.
      throw new OutlookAuthorizationError('unavailable')
    }
  }
  async save(pending: PendingOutlookAuthorization): Promise<void> {
    const parsed = Pending.safeParse(pending)
    if (!parsed.success) throw new OutlookAuthorizationError('invalid')
    await this.call('save', parsed.data)
  }
  async consume(state: string): Promise<PendingOutlookAuthorization | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(state)) return null
    const result = await this.call('consume', { state })
    if (result === null) return null
    const parsed = Pending.safeParse(result)
    if (!parsed.success) throw new OutlookAuthorizationError('invalid')
    return parsed.data
  }
  async persist(authorization: OutlookAuthorization): Promise<void> {
    const parsed = Grant.safeParse(authorization)
    if (!parsed.success) throw new OutlookAuthorizationError('invalid')
    await this.call('persist', parsed.data)
  }
  /** Renueva bajo el bloqueo transaccional del propietario y confirma la rotación antes de leer Graph. */
  async accessToken(config: OutlookConfiguration, send: typeof fetch = fetch, now = Date.now()): Promise<string> {
    let active = false
    try {
      await this.db.query('begin')
      active = true
      const parsed = Grant.safeParse(await this.call('read'))
      if (!parsed.success) throw new OutlookAuthorizationError('reauthorization')
      let authorization = parsed.data
      if (authorization.expiresAt <= now + 60000) {
        await renewOutlookAuthorization(
          config,
          authorization.refreshToken,
          async (renewed) => {
            const checked = Grant.safeParse(renewed)
            if (!checked.success) throw new OutlookAuthorizationError('invalid')
            await this.call('rotate', checked.data)
            authorization = checked.data
          },
          send,
          now,
        )
      }
      await this.db.query('commit')
      active = false
      return authorization.accessToken
    } catch (error) {
      if (active) await this.db.query('rollback').catch(() => {})
      if (error instanceof OutlookAuthorizationError) throw error
      throw new OutlookAuthorizationError('unavailable')
    }
  }
  async status(): Promise<z.infer<typeof Status>> {
    const result = Status.safeParse(await this.call('status'))
    if (!result.success) throw new OutlookAuthorizationError('invalid')
    return result.data
  }
  async disconnect(): Promise<void> {
    await this.call('disconnect')
  }
}
