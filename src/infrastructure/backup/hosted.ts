import { createHash, createPublicKey, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { runBackup } from '@/application/backup-job'
import type { HostedJob, JobContext } from '../../../ops/hosted-jobs/bff.mjs'
import { BACKUP_SCHEMA_VERSION, BACKUP_TABLES } from '../db/backup'
import { sealBackup } from '../db/sealed-backup'
import { externalJobMonitor } from '../operations/monitor'
import { BackupHostedConfig, nativeJobConfig, nativeJobConnection } from '../operations/native'
import { oneDriveBackupStore } from './onedrive'
import { refreshBackupAuthorization } from './refresh'

const Manifest = z.strictObject({
  format: z.literal(1),
  schema: z.literal(BACKUP_SCHEMA_VERSION),
  tables: z
    .array(z.strictObject({ name: z.string().max(120), sha256: z.string().regex(/^[a-f0-9]{64}$/) }))
    .length(BACKUP_TABLES.length),
})
/** Reutiliza snapshot, cifrado, verificación y retención existentes. La privada de recuperación no está en el servidor. */
export function createLazyBackupJob(
  env: Readonly<Record<string, string | undefined>>,
  context: JobContext,
): HostedJob<true> {
  let connection: ReturnType<typeof nativeJobConnection> | null = null,
    active = false,
    publicKey = '',
    monitorUrl = ''
  let config: z.infer<typeof BackupHostedConfig> | null = null
  return {
    async claim() {
      config = BackupHostedConfig.parse(nativeJobConfig(env, 'backup'))
      publicKey = env.SALDO_BACKUP_PUBLIC_KEY ?? ''
      if (
        publicKey.length > 16384 ||
        !publicKey.startsWith('-----BEGIN PUBLIC KEY-----') ||
        publicKey.includes('PRIVATE KEY')
      )
        throw new Error('Clave pública no configurada')
      createPublicKey(publicKey)
      monitorUrl = env.SALDO_BACKUP_MONITOR_URL ?? ''
      externalJobMonitor(monitorUrl, context.send)
      connection = nativeJobConnection(config, context, 'saldo_backup_operator')
      await connection.open()
      const { rows } = await connection.query('select backup_api.claim_job() accepted')
      return rows[0]?.accepted === true ? true : null
    },
    async runChunk({ send }) {
      if (!connection || !config) throw new Error('Respaldo no abierto')
      const db = connection,
        expected = config,
        monitor = externalJobMonitor(monitorUrl, send)
      await monitor('start')
      let token: string | undefined
      const outcome = await runBackup({
        now: () => new Date(),
        id: randomUUID,
        retentionDays: 30,
        exclusive: async (run) => {
          const { rows } = await db.query('select pg_try_advisory_lock(720651,1) acquired')
          if (rows[0]?.acquired !== true) throw new Error('Respaldo en curso')
          active = true
          try {
            const { rows } = await db.query('select backup_api.configuration() configuration')
            const state = z
              .object({
                namespace: z.literal('personal'),
                ownerId: z.uuid(),
                publicKeySha256: z.string().regex(/^[a-f0-9]{64}$/),
                authorization: z.unknown(),
              })
              .parse(rows[0]?.configuration)
            const fingerprint = createHash('sha256')
              .update(createPublicKey(publicKey).export({ type: 'spki', format: 'der' }))
              .digest('hex')
            if (
              state.ownerId !== expected.ownerId ||
              state.namespace !== expected.namespace ||
              state.publicKeySha256 !== fingerprint
            )
              throw new Error('Respaldo incompatible')
            token = await refreshBackupAuthorization(
              state.authorization,
              async (refresh) => {
                await db.query('select backup_api.rotate_authorization($1)', [refresh])
              },
              send,
            )
            return await run()
          } finally {
            await db.query('select pg_advisory_unlock(720651,1)')
            active = false
          }
        },
        snapshot: async () => {
          const { rows } = await db.query('select backup_api.snapshot() snapshot')
          const plain = rows[0]?.snapshot
          if (typeof plain !== 'string' || Buffer.byteLength(plain, 'utf8') > 5 * 1024 * 1024 - 4096)
            throw new Error('Snapshot fuera del límite validado')
          const newline = plain.indexOf('\n')
          if (newline < 0 || newline > 20000) throw new Error('Snapshot no reconocido')
          const header = Manifest.parse(JSON.parse(plain.slice(0, newline)))
          if (
            new Set(header.tables.map((t) => t.name)).size !== BACKUP_TABLES.length ||
            header.tables.some((t) => !BACKUP_TABLES.includes(t.name as (typeof BACKUP_TABLES)[number]))
          )
            throw new Error('Snapshot incompleto')
          return plain
        },
        seal: (plain) => sealBackup(plain, publicKey),
        storage: oneDriveBackupStore(
          async () => {
            if (!token) throw new Error('Autorización no disponible')
            return token
          },
          send,
          expected.namespace,
          expected.ownerId,
        ),
        record: async (result) => {
          await db.query('select backup_api.record($1::jsonb)', [JSON.stringify(result)])
        },
        alert: async () => monitor('failure'),
      })
      if (outcome.status !== 'success') throw new Error('Respaldo no completado')
      await monitor('success')
      return { state: 'completed' }
    },
    async fail(_claim, cleanup) {
      if (monitorUrl) await externalJobMonitor(monitorUrl, cleanup.send)('failure').catch(() => {})
    },
    async close() {
      // Cerrar la sesión también libera un lock de resultado incierto, sin iniciar otro snapshot.
      if (active) active = false
      await connection?.close()
    },
  }
}
