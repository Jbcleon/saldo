import type { LedgerReader, SaldoSession } from '@/application/ports'
import { openLocalSession } from '@/infrastructure/local/session'
import { type Runtime, runtimeOf } from '@/infrastructure/runtime'
import { demoReader, type Scenario } from './demo-reader'

export type SearchParams = Promise<Record<string, string | string[] | undefined>>

export const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

const SCENARIOS: Scenario[] = ['normal', 'vacio', 'error', 'lento']

export const getMode = (): Runtime['mode'] => runtimeOf(process.env).mode

/**
 * Sesión con escritura. `null` en la demostración, que es de solo lectura.
 * Junto con `getReader`, es el único punto donde la interfaz obtiene datos.
 */
export function getSession(): SaldoSession | null {
  const runtime = runtimeOf(process.env)
  return runtime.mode === 'local' ? openLocalSession(runtime.databaseUrl) : null
}

/** `escenario` solo existe en la demostración, para revisar estados con datos sintéticos. */
export function getReader(params: Record<string, string | string[] | undefined> = {}): LedgerReader {
  const session = getSession()
  if (session) return session.reader
  return demoReader(SCENARIOS.find((scenario) => scenario === first(params.escenario)) ?? 'normal')
}
