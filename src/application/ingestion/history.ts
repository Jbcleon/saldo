import { fail, ok, type Result } from '@/contracts'

/** Estado del histórico, separado del cursor delta de sincronización incremental. */
export type HistoryProgress = { next: string | null; completed: boolean; pages: number; found: number }
export interface HistoryPage<T> {
  items: readonly T[]
  next: string | null
}
export interface HistoryJob<T> {
  /** El adaptador serializa el turno por conexión y no acepta un propietario del cliente. */
  exclusive<R>(run: () => Promise<R>): Promise<R>
  progress(): Promise<HistoryProgress>
  read(next: string | null): Promise<HistoryPage<T>>
  /** Recibe los elementos con idempotencia y actualiza progreso en la misma transacción. */
  persist(page: HistoryPage<T>, expected: HistoryProgress): Promise<HistoryProgress>
}
/** Turnos cortos y recuperables. Un fallo conserva la última página completa, sin confirmar movimientos financieros. */
export async function runHistory<T>(job: HistoryJob<T>, pageBudget = 5): Promise<Result<HistoryProgress>> {
  if (!Number.isInteger(pageBudget) || pageBudget < 1 || pageBudget > 20) return fail('invalid_input', 'history')
  try {
    return await job.exclusive(async () => {
      let progress = await job.progress()
      for (let page = 0; page < pageBudget && !progress.completed; page++) {
        const result = await job.read(progress.next)
        if (result.next !== null && result.next === progress.next) return fail('unavailable', 'history')
        progress = await job.persist(result, progress)
      }
      return ok(progress)
    })
  } catch {
    return fail('unavailable', 'history')
  }
}
