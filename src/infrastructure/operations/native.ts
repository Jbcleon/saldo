import { Client } from 'pg'
import { z } from 'zod'
import type { JobContext } from '../../../ops/hosted-jobs/bff.mjs'
import { requireTime } from '../../../ops/hosted-jobs/deadline.mjs'
import { deploymentOf, personalSetupAllowed } from '../deployment'
import { runtimeOf } from '../runtime'

const Config = z.strictObject({
  host: z.string().regex(/^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/),
  port: z.literal(5432),
  database: z.literal('postgres'),
  user: z.string().min(1).max(120),
  password: z.string().min(24).max(256),
  ca: z.string().min(100).max(16000),
  namespace: z.literal('personal'),
})
export const BackupHostedConfig = Config.safeExtend({ ownerId: z.uuid() })
export type NativeConfig = z.infer<typeof Config>

/** Backend y usuario nativo deben pertenecer al mismo proyecto personal; sin configuración administrativa ni TLS opcional. */
export function nativeJobConfig(env: Readonly<Record<string, string | undefined>>, kind: 'backup' | 'mail') {
  const deployment = deploymentOf(env),
    runtime = runtimeOf(env)
  if (
    runtime.mode !== 'private' ||
    (deployment.kind !== 'production' && !(kind === 'backup' && personalSetupAllowed(env)))
  )
    throw new Error('Job operacional no habilitado')
  const raw = env[kind === 'backup' ? 'SALDO_BACKUP_DATABASE_CONFIG' : 'SALDO_OUTLOOK_WORKER_DATABASE_CONFIG'] ?? ''
  if (raw.length > 24000) throw new Error('Configuración operacional inválida')
  const schema = kind === 'backup' ? BackupHostedConfig : Config
  const stored = schema.partial({ ca: true }).parse(JSON.parse(raw || '{}'))
  const parsed = schema.parse({
    ...stored,
    ca: stored.ca ?? env.SALDO_SUPABASE_DATABASE_CA ?? env.SALDO_OUTLOOK_DATABASE_CA,
  })
  const role = kind === 'backup' ? 'saldo_backup_runner' : 'saldo_mail_worker'
  if (
    parsed.user !== `${role}.${new URL(runtime.supabaseUrl).hostname.split('.')[0]}` ||
    !parsed.ca.startsWith('-----BEGIN CERTIFICATE-----')
  )
    throw new Error('Configuración operacional inválida')
  return parsed
}

/** Una conexión por turno. El timeout de servidor cancela SQL aunque se pierda la conexión del solicitante. */
export function nativeJobConnection(config: NativeConfig, context: JobContext, role?: 'saldo_backup_operator') {
  let client: Client | null = null,
    closing: Promise<void> | null = null
  const close = async () => {
    if (client && !closing) closing = client.end().catch(() => {})
    await closing
  }
  return {
    async open() {
      requireTime(context.deadline, context.signal)
      client = new Client({
        host: config.host,
        port: config.port,
        database: config.database,
        user: config.user,
        password: config.password,
        ssl: { rejectUnauthorized: true, servername: config.host, ca: config.ca },
        connectionTimeoutMillis: 1500,
        statement_timeout: 1000,
        lock_timeout: 800,
        query_timeout: 1300,
        application_name: role ? 'saldo-backup-hosted' : 'saldo-mail-hosted',
      })
      client.on('error', () => {})
      context.signal.addEventListener(
        'abort',
        () => {
          void close()
        },
        { once: true },
      )
      try {
        await client.connect()
        requireTime(context.deadline, context.signal)
        if (role) await client.query('set role saldo_backup_operator')
      } catch {
        await close()
        throw new Error('No fue posible abrir el job operacional')
      }
    },
    async query(text: string, values?: unknown[]) {
      if (!client) throw new Error('Job operacional no abierto')
      if (text.trim().toLowerCase() === 'rollback') {
        try {
          return await client.query('rollback')
        } catch {
          throw new Error('No fue posible cerrar el turno operacional')
        }
      }
      const remaining = requireTime(context.deadline, context.signal)
      const timeout = Math.max(1, Math.min(1000, Math.floor(remaining)))
      try {
        await client.query(`set statement_timeout=${timeout}`)
        const result = await client.query(text, values)
        requireTime(context.deadline, context.signal)
        return result
      } catch {
        throw new Error('No fue posible completar el job operacional')
      }
    },
    close,
  }
}
