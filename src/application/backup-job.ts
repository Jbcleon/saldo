/** El almacenamiento solo recibe bytes ya cifrados. La programación y OAuth son adaptadores externos. */
export interface BackupStorage {
  list(): Promise<readonly string[]>
  write(name: string, encrypted: Uint8Array): Promise<void>
  read(name: string): Promise<Uint8Array>
  remove(name: string): Promise<void>
}

export const BACKUP_NAME = /^saldo-v1-(\d{4}-\d{2}-\d{2})T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f-]{36}\.saldo\.enc$/
export type BackupOutcome = {
  status: 'success' | 'warning' | 'failure'
  at: string
  name: string | null
  reason: 'retention_failed' | 'backup_failed' | 'status_failed' | null
}
export type BackupJob = {
  storage: BackupStorage
  snapshot(): Promise<string>
  seal(plaintext: string): Uint8Array
  /** El adaptador mantiene un lock exclusivo durante toda la ejecución y lo libera al fallar. */
  exclusive<T>(run: () => Promise<T>): Promise<T>
  record(outcome: BackupOutcome): Promise<void>
  alert(outcome: BackupOutcome): Promise<void>
  now(): Date
  id(): string
  retentionDays: number
}

/** Guarda, relee y verifica antes de podar; conserva una copia diaria UTC entre las generadas por este proceso. */
export async function runBackup(job: BackupJob): Promise<BackupOutcome> {
  if (!Number.isInteger(job.retentionDays) || job.retentionDays < 1 || job.retentionDays > 365)
    throw new Error('Retención inválida')
  return job.exclusive(async () => {
    const at = job.now().toISOString(),
      name = `saldo-v1-${at.replace(/[:.]/g, '-')}-${job.id()}.saldo.enc`
    if (!BACKUP_NAME.test(name)) throw new Error('Identificador de copia inválido')
    let verified = false
    let outcome: BackupOutcome
    try {
      const encrypted = job.seal(await job.snapshot())
      if (encrypted.length === 0) throw new Error('Copia vacía')
      await job.storage.write(name, encrypted)
      const recovered = await job.storage.read(name)
      if (recovered.length !== encrypted.length || !encrypted.every((value, i) => recovered[i] === value))
        throw new Error('Copia incompleta')
      verified = true
      const days = new Set<string>()
      for (const item of [...(await job.storage.list())]
        .filter((n) => BACKUP_NAME.test(n) && n <= name)
        .sort()
        .reverse()) {
        const day = BACKUP_NAME.exec(item)?.[1]
        if (!day) continue
        const duplicate = days.has(day)
        days.add(day)
        if (duplicate || days.size > job.retentionDays) await job.storage.remove(item)
      }
      outcome = { status: 'success', at, name, reason: null }
    } catch {
      outcome = {
        status: verified ? 'warning' : 'failure',
        at,
        name: verified ? name : null,
        reason: verified ? 'retention_failed' : 'backup_failed',
      }
    }
    try {
      await job.record(outcome)
    } catch {
      const failed: BackupOutcome = { ...outcome, status: 'failure', reason: 'status_failed' }
      await job.alert(failed)
      return failed
    }
    if (outcome.status !== 'success') await job.alert(outcome)
    return outcome
  })
}

/** Un monitor independiente llama esta función aun cuando el job no se ejecutó. */
export function backupFreshness(lastSuccess: string | null, now: Date): 'unknown' | 'current' | 'warning' | 'overdue' {
  if (lastSuccess === null) return 'unknown'
  const age = now.getTime() - Date.parse(lastSuccess)
  if (!Number.isFinite(age) || age < 0) return 'unknown'
  return age >= 24 * 60 * 60 * 1000 ? 'overdue' : age >= 20 * 60 * 60 * 1000 ? 'warning' : 'current'
}
