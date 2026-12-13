import type { LedgerReader } from '@/application/ports'
import { demoReader, type Scenario } from './demo-reader'

export type SearchParams = Promise<Record<string, string | string[] | undefined>>

export const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

const SCENARIOS: Scenario[] = ['normal', 'vacio', 'error', 'lento']

/**
 * Único punto donde la interfaz obtiene datos. Con persistencia real devolverá el adaptador ligado a la sesión
 * y `escenario`, que solo existe para revisar estados con datos sintéticos, desaparece.
 */
export function getReader(params: Record<string, string | string[] | undefined> = {}): LedgerReader {
  return demoReader(SCENARIOS.find((scenario) => scenario === first(params.escenario)) ?? 'normal')
}
