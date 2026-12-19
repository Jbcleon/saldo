import { describe, expect, it, vi } from 'vitest'
import { type BackupJob, type BackupOutcome, backupFreshness, runBackup } from '@/application/backup-job'

const id = '00000000-0000-4000-8000-000000000001'
const name = (day: string, hour = '00') => `saldo-v1-2026-12-${day}T${hour}-00-00-000Z-${id}.saldo.enc`
function fixture() {
  const files = new Map<string, Uint8Array>()
  const outcomes: BackupOutcome[] = []
  const job: BackupJob = {
    storage: {
      list: async () => [...files.keys()],
      write: async (n, b) => {
        files.set(n, b)
      },
      read: async (n) => files.get(n) ?? new Uint8Array(),
      remove: async (n) => {
        files.delete(n)
      },
    },
    snapshot: async () => 'contenido privado sintético',
    seal: () => new Uint8Array([9, 8, 7]),
    exclusive: async (run) => run(),
    record: async (o) => {
      outcomes.push(o)
    },
    alert: vi.fn(),
    now: () => new Date('2026-12-31T12:00:00Z'),
    id: () => id,
    retentionDays: 30,
  }
  return { files, outcomes, job }
}
describe('respaldo verificado y retención diaria', () => {
  it('retiene treinta días, deduplica el día y conserva archivos ajenos', async () => {
    const { job, files, outcomes } = fixture()
    for (let d = 1; d <= 30; d++) files.set(name(String(d).padStart(2, '0')), new Uint8Array([1]))
    files.set(name('30', '01'), new Uint8Array([1]))
    files.set('evidencia.txt', new Uint8Array([1]))
    const result = await runBackup(job)
    expect(result.status).toBe('success')
    expect(outcomes).toEqual([result])
    expect(job.alert).not.toHaveBeenCalled()
    expect(files.has(name('01'))).toBe(false)
    expect(files.has(name('30'))).toBe(false)
    expect(files.has('evidencia.txt')).toBe(true)
    expect(files.size).toBe(31)
    expect(files.get(result.name ?? '')).toEqual(new Uint8Array([9, 8, 7]))
  })
  it('no poda si guardar o verificar falla, y registra el fallo sin datos privados', async () => {
    const { job, files, outcomes } = fixture()
    files.set(name('01'), new Uint8Array([1]))
    job.storage.read = async () => new Uint8Array([0])
    expect((await runBackup(job)).status).toBe('failure')
    expect(files.has(name('01'))).toBe(true)
    expect(JSON.stringify(outcomes)).not.toContain('contenido privado')
    expect(job.alert).toHaveBeenCalledWith(expect.objectContaining({ reason: 'backup_failed' }))
  })
  it('conserva la copia verificada y avisa si falla retención o publicación del estado', async () => {
    const { job } = fixture()
    job.storage.list = async () => {
      throw new Error('detalle privado')
    }
    expect((await runBackup(job)).status).toBe('warning')
    job.record = async () => {
      throw new Error('fallo privado')
    }
    expect((await runBackup(job)).reason).toBe('status_failed')
    expect(job.alert).toHaveBeenCalledWith(expect.objectContaining({ reason: 'status_failed' }))
  })
  it('nombres futuros no hacen borrar la copia actual y rechaza configuración inválida', async () => {
    const { job, files } = fixture()
    for (let d = 1; d <= 31; d++)
      files.set(name(String(d).padStart(2, '0')).replace('2026-', '2099-'), new Uint8Array([1]))
    const result = await runBackup(job)
    expect(files.has(result.name ?? '')).toBe(true)
    job.retentionDays = 0
    await expect(runBackup(job)).rejects.toThrow('Retención')
  })
  it('el monitor distingue falta de evidencia, aviso y RPO superado', () => {
    const now = new Date('2026-12-31T12:00:00Z')
    expect(backupFreshness(null, now)).toBe('unknown')
    expect(backupFreshness('2027-01-01T12:00:00Z', now)).toBe('unknown')
    expect(backupFreshness('2026-12-31T00:00:00Z', now)).toBe('current')
    expect(backupFreshness('2026-12-30T16:00:00Z', now)).toBe('warning')
    expect(backupFreshness('2026-12-30T12:00:00Z', now)).toBe('overdue')
  })
})
