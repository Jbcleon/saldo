import { afterEach, expect, it, vi } from 'vitest'
import { POST as backup } from '@/app/api/operations/backup/route'
import { POST as mail } from '@/app/api/operations/mail-sync/route'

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
