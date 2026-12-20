import { z } from 'zod'
import { DetectedImportContentSchema, InstantSchema, SourceIdSchema } from '@/contracts'
import { OutlookAuthorizationError, type OutlookConfiguration, renewOutlookAuthorization } from './authorization'
import type { VerifiedMailSession } from './session'
import type { MailCheckpoint, MailDetection, MailJob, MailJobWriter } from './worker'

export interface MailSqlClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

const Checkpoint = z.strictObject({
  phase: z.enum(['history', 'delta']),
  page: z.string().max(16000).nullable(),
  cursor: z.string().max(16000).nullable(),
})
const Period = z.strictObject({ from: InstantSchema, to: InstantSchema }).refine((p) => p.from < p.to)
const Claimed = z.strictObject({
  lease: z.uuid(),
  folder: z.string().min(1).max(1024),
  period: Period,
  liveFrom: InstantSchema,
  checkpoint: Checkpoint,
  readerVersion: z.string().regex(/^[a-f0-9]{64}$/),
  approvedSources: z
    .array(z.strictObject({ id: SourceIdSchema, version: z.number().int().min(1).max(999999999) }))
    .max(20),
})
const Grant = z.strictObject({
  accessToken: z.string().min(1).max(32768),
  refreshToken: z.string().min(1).max(16384),
  expiresAt: z.number().int().positive(),
})
const Detection = DetectedImportContentSchema
export const MailSourceStatusSchema = z.strictObject({
  folder: z.string().min(1).max(1024),
  from: InstantSchema,
  to: InstantSchema,
  phase: z.enum(['history', 'delta']),
  running: z.boolean(),
  detected: z.string().regex(/^\d{1,19}$/),
  lastSyncedAt: InstantSchema.nullable(),
  error: z.enum(['unauthorized', 'unavailable']).nullable(),
})
export type MailSourceStatus = z.infer<typeof MailSourceStatusSchema>
export const MailSourceViewSchema = z.strictObject({ enabled: z.boolean(), job: MailSourceStatusSchema.nullable() })
export type MailSourceView = z.infer<typeof MailSourceViewSchema>
export type ClaimedMailJob = MailJob & { lease: string; folder: string }
export class MailJobError extends Error {
  constructor(readonly reason: 'unauthorized' | 'unavailable' = 'unavailable') {
    super('La sincronización de correo no está disponible')
  }
}

/** Nativo y dedicado: sin propietario externo ni client/admin key de Data API. */
export class PostgresMailWorker implements MailJobWriter {
  private claimed: ClaimedMailJob | null = null
  constructor(private readonly db: MailSqlClient) {}
  private async call(operation: string, input: object = {}): Promise<unknown> {
    try {
      const { rows } = await this.db.query('select mail_api.work($1::text,$2::jsonb) result', [
        operation,
        JSON.stringify(input),
      ])
      if (rows.length !== 1) throw new MailJobError()
      return rows[0]?.result
    } catch {
      throw new MailJobError()
    }
  }
  private lease(): string {
    if (!this.claimed) throw new MailJobError()
    return this.claimed.lease
  }
  async claim(): Promise<ClaimedMailJob | null> {
    const value = Claimed.nullable().safeParse(await this.call('claim'))
    if (!value.success) throw new MailJobError()
    this.claimed = value.data
    return this.claimed
  }
  async known(keys: readonly string[]): Promise<readonly string[]> {
    const list = z
      .array(z.string().regex(/^[a-f0-9]{64}$/))
      .max(100)
      .parse(keys)
    const value = await this.call('known', { lease: this.lease(), keys: list })
    const result = z
      .array(z.string().regex(/^[a-f0-9]{64}$/))
      .max(100)
      .safeParse(value)
    if (!result.success) throw new MailJobError()
    return result.data
  }
  async commit(rows: readonly MailDetection[], checkpoint: MailCheckpoint, reset = false): Promise<void> {
    await this.call('commit', {
      lease: this.lease(),
      rows: z.array(Detection).max(100).parse(rows),
      checkpoint: Checkpoint.parse(checkpoint),
      reset,
    })
  }
  async fail(reason: 'unauthorized' | 'unavailable'): Promise<void> {
    await this.call('fail', { lease: this.lease(), reason })
    this.claimed = null
  }
  async release(): Promise<void> {
    if (!this.claimed) return
    try {
      await this.call('release', { lease: this.claimed.lease })
    } finally {
      this.claimed = null
    }
  }
  /** Mismo mutex de custodia que el cliente web; confirma refresh rotado antes de entregar acceso. */
  async accessToken(config: OutlookConfiguration, send: typeof fetch = fetch, now = Date.now()): Promise<string> {
    const lease = this.lease()
    let active = false
    try {
      await this.db.query('begin')
      active = true
      let grant = Grant.parse(await this.call('grant', { lease }))
      if (grant.expiresAt <= now + 60000) {
        await renewOutlookAuthorization(
          config,
          grant.refreshToken,
          async (renewed) => {
            const value = Grant.parse(renewed)
            await this.call('rotate', { lease, grant: value })
            grant = value
          },
          send,
          now,
        )
      }
      await this.db.query('commit')
      active = false
      return grant.accessToken
    } catch (error) {
      if (active) await this.db.query('rollback').catch(() => {})
      throw new MailJobError(
        error instanceof OutlookAuthorizationError && error.reason === 'reauthorization'
          ? 'unauthorized'
          : 'unavailable',
      )
    }
  }
}

export class PostgresMailSources {
  constructor(
    private readonly db: MailSqlClient,
    private readonly session: VerifiedMailSession,
  ) {}
  private async call(operation: 'configure' | 'status' | 'sync', input: object = {}): Promise<MailSourceView> {
    try {
      const { rows } = await this.db.query('select mail_api.jobs($1::jsonb,$2::text,$3::jsonb) result', [
        JSON.stringify(this.session),
        operation,
        JSON.stringify(input),
      ])
      if (rows.length !== 1) throw new MailJobError()
      return MailSourceViewSchema.parse(rows[0]?.result)
    } catch {
      throw new MailJobError()
    }
  }
  status() {
    return this.call('status')
  }
  sync() {
    return this.call('sync')
  }
  configure(input: { folder: string; from: string; to: string }) {
    const period = Period.parse({ from: input.from, to: input.to })
    const folder = z
      .string()
      .regex(/^[A-Za-z0-9_+=/.-]+$/)
      .max(1024)
      .refine((value) => value !== '.' && value !== '..')
      .parse(input.folder)
    return this.call('configure', { folder, ...period })
  }
}
