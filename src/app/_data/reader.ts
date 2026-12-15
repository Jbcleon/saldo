import { readCommitments } from '@/application/commitments'
import type { LedgerReader, SaldoSession } from '@/application/ports'
import type { Commitments, Horizon, Result } from '@/contracts'
import { openLocalSession } from '@/infrastructure/local/session'
import { type Runtime, runtimeOf } from '@/infrastructure/runtime'
import { openPrivateSession } from '@/infrastructure/supabase/session'
import { authenticatedClient } from '../_auth/server'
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
  if (runtime.mode === 'local') return openLocalSession(runtime.databaseUrl)
  return runtime.mode === 'private' ? openPrivateSession(authenticatedClient) : null
}

/** `escenario` solo existe en la demostración, para revisar estados con datos sintéticos. */
export function getReader(params: Record<string, string | string[] | undefined> = {}): LedgerReader {
  const session = getSession()
  if (session) return session.reader
  return demoReader(SCENARIOS.find((scenario) => scenario === first(params.escenario)) ?? 'normal')
}

/** `null` en la demostración, que no calcula compromisos. */
export async function getCommitments(horizon: Horizon): Promise<Result<Commitments> | null> {
  const session = getSession()
  return session ? readCommitments(horizon, session) : null
}
