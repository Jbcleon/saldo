import { afterEach, expect, it, vi } from 'vitest'
import { POST as backup } from '@/app/api/operations/backup/route'
import { POST as mail } from '@/app/api/operations/mail-sync/route'
import { nativeJobConfig } from '@/infrastructure/operations/native'

const factories = vi.hoisted(() => ({ backup: vi.fn(), mail: vi.fn() }))
vi.mock('@/infrastructure/backup/hosted', () => ({ createLazyBackupJob: factories.backup }))
vi.mock('@/infrastructure/ingestion/mail/hosted', () => ({ createLazyMailJob: factories.mail }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})
const request = (path: string, token?: string) =>
  new Request(`https://saldo.example.test/api/operations/${path}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: '',
  })
it('ambos endpoints cerrados por defecto sin abrir conexiones ni acceder a secretos de DB', async () => {
  vi.stubEnv('SALDO_HOSTED_JOBS_ENABLED', undefined)
  expect((await backup(request('backup'))).status).toBe(503)
  expect((await mail(request('mail-sync'))).status).toBe(503)
  expect(factories.backup).not.toHaveBeenCalled()
  expect(factories.mail).not.toHaveBeenCalled()
})
it('gates explícitos no sustituyen la credencial del servidor', async () => {
  vi.stubEnv('SALDO_HOSTED_JOBS_ENABLED', 'approved')
  vi.stubEnv('SALDO_BACKUP_JOBS_ENABLED', 'approved')
  vi.stubEnv('SALDO_MAIL_JOBS_ENABLED', 'approved')
  vi.stubEnv('SALDO_BACKUP_JOB_SECRET', 'b'.repeat(43))
  vi.stubEnv('SALDO_MAIL_JOB_SECRET', 'm'.repeat(43))
  expect((await backup(request('backup'))).status).toBe(401)
  expect((await mail(request('mail-sync', 'b'.repeat(43)))).status).toBe(401)
  expect(factories.backup).not.toHaveBeenCalled()
  expect(factories.mail).not.toHaveBeenCalled()
})
it('la consulta o el cuerpo del caller no eligen otra tarea ni se abren conexiones', async () => {
  vi.stubEnv('SALDO_HOSTED_JOBS_ENABLED', 'approved')
  vi.stubEnv('SALDO_MAIL_JOBS_ENABLED', 'approved')
  vi.stubEnv('SALDO_MAIL_JOB_SECRET', 'm'.repeat(43))
  expect((await mail(request('mail-sync?owner=otro', 'm'.repeat(43)))).status).toBe(401)
  expect(factories.mail).not.toHaveBeenCalled()
})

it('los trabajos comparten el certificado de Supabase y fallan si falta', () => {
  const ca = `-----BEGIN CERTIFICATE-----\n${'c'.repeat(100)}\n-----END CERTIFICATE-----`
  const connection = {
    host: 'aws-0-us-east-2.pooler.supabase.com',
    port: 5432,
    database: 'postgres',
    password: 'a'.repeat(24),
    namespace: 'personal',
  }
  const env = {
    SALDO_DATA_MODE: 'private',
    SALDO_DEPLOYMENT_KIND: 'production',
    SALDO_PRODUCTION_AUTHORIZATION: 'approved',
    SALDO_APP_ORIGIN: 'https://saldo.example.test',
    SALDO_PREVIEW_APP_ORIGIN: 'https://preview.example.test',
    SALDO_SUPABASE_URL: 'https://personal.supabase.co',
    SALDO_PREVIEW_SUPABASE_URL: 'https://preview.supabase.co',
    SALDO_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
    SALDO_BACKUP_DATABASE_CONFIG: JSON.stringify({
      ...connection,
      ownerId: '41a61794-5ab2-4bda-829f-b414fa93bae7',
      user: 'saldo_backup_runner.personal',
    }),
    SALDO_OUTLOOK_WORKER_DATABASE_CONFIG: JSON.stringify({
      ...connection,
      user: 'saldo_mail_worker.personal',
    }),
  }
  expect(nativeJobConfig({ ...env, SALDO_SUPABASE_DATABASE_CA: ca }, 'backup').ca).toBe(ca)
  expect(nativeJobConfig({ ...env, SALDO_OUTLOOK_DATABASE_CA: ca }, 'mail').ca).toBe(ca)
  expect(() => nativeJobConfig(env, 'mail')).toThrow()
})
