import '../db/typescript.mjs'
import { createHash, createPublicKey, randomUUID } from 'node:crypto'
import pg from 'pg'
import { z } from 'zod'

const { runBackup } = await import('../../src/application/backup-job.ts')
const { externalBackupMonitor } = await import('../../src/infrastructure/backup/monitor.ts')
const { oneDriveBackupStore } = await import('../../src/infrastructure/backup/onedrive.ts')
const { refreshBackupAuthorization } = await import('../../src/infrastructure/backup/refresh.ts')
const { sealBackup } = await import('../../src/infrastructure/db/sealed-backup.ts')

// Secreto del entorno protegido, nunca argumento, fichero de artefacto o salida del proceso.
const Config = z
  .object({
    host: z.string().regex(/^[a-z0-9-]+\.pooler\.supabase\.com$/),
    port: z.literal(5432),
    database: z.literal('postgres'),
    user: z.string().regex(/^saldo_backup_runner\.[a-z0-9]+$/),
    password: z.string().min(24).max(256),
    ca: z.string().min(100).max(16000),
    namespace: z.enum(['preview', 'personal']),
    ownerId: z.string().uuid(),
  })
  .strict()
let client,
  monitor,
  active = false
try {
  const config = Config.parse(JSON.parse(process.env.SALDO_BACKUP_DATABASE_CONFIG ?? '{}'))
  const publicKey = process.env.SALDO_BACKUP_PUBLIC_KEY ?? ''
  monitor = externalBackupMonitor(process.env.SALDO_BACKUP_MONITOR_URL ?? '')
  await monitor('start')
  client = new pg.Client({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl: { rejectUnauthorized: true, servername: config.host, ca: config.ca },
    connectionTimeoutMillis: 10000,
    query_timeout: 60000,
    statement_timeout: 60000,
    application_name: 'saldo-backup-runner',
  })
  await client.connect()
  await client.query('set role saldo_backup_operator')
  let accessToken
  const outcome = await runBackup({
    now: () => new Date(),
    id: () => randomUUID(),
    retentionDays: 30,
    exclusive: async (run) => {
      const { rows } = await client.query('select pg_try_advisory_lock(720651,1) as acquired')
      if (rows[0]?.acquired !== true) throw new Error('Ya hay una copia en curso')
      active = true
      try {
        const { rows } = await client.query('select backup_api.configuration() as configuration')
        const state = rows[0]?.configuration
        const fingerprint = createHash('sha256')
          .update(createPublicKey(publicKey).export({ type: 'spki', format: 'der' }))
          .digest('hex')
        if (
          state?.namespace !== config.namespace ||
          state.ownerId !== config.ownerId ||
          state.publicKeySha256 !== fingerprint
        )
          throw new Error('Configuración de respaldo incompatible')
        accessToken = await refreshBackupAuthorization(state.authorization, async (refresh) => {
          await client.query('select backup_api.rotate_authorization($1)', [refresh])
        })
        return await run()
      } finally {
        await client.query('select pg_advisory_unlock(720651,1)')
        active = false
      }
    },
    snapshot: async () => {
      const { rows } = await client.query('select backup_api.snapshot() as snapshot')
      if (typeof rows[0]?.snapshot !== 'string') throw new Error('Snapshot no disponible')
      return rows[0].snapshot
    },
    seal: (plain) => sealBackup(plain, publicKey),
    storage: oneDriveBackupStore(
      async () => {
        if (!accessToken) throw new Error('Autorización no disponible')
        return accessToken
      },
      fetch,
      config.namespace,
      config.ownerId,
    ),
    record: async (outcome) => {
      await client.query('select backup_api.record($1::jsonb)', [JSON.stringify(outcome)])
    },
    alert: async () => monitor('failure'),
  })
  if (outcome.status !== 'success') throw new Error('Respaldo incompleto')
  await monitor('success')
  console.log('Respaldo cifrado verificado y retención aplicada.')
} catch {
  // Ni errores del SDK ni de PostgreSQL llegan al log: pueden contener valores privados.
  if (monitor) await monitor('failure').catch(() => {})
  console.error('No se completó el respaldo. Revisar el monitor y el registro operativo privado.')
  process.exitCode = 1
} finally {
  if (client) {
    if (active) await client.query('select pg_advisory_unlock(720651,1)').catch(() => {})
    await client.end().catch(() => {})
  }
}
