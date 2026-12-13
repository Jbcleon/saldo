import type { LedgerReader, SaldoSession } from '@/application/ports'
import {
  fail,
  type OpenAccount,
  type OpenedAccount,
  type RecordOpening,
  type ResolvedReview,
  type Result,
} from '@/contracts'
import { type Runtime, runtimeOf } from '@/infrastructure/runtime'
import { demoReader, type Scenario } from './demo-reader'

export type SearchParams = Promise<Record<string, string | string[] | undefined>>

export const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

const SCENARIOS: Scenario[] = ['normal', 'vacio', 'error', 'lento']

export const getMode = (): Runtime['mode'] => runtimeOf(process.env).mode

/** Lo que las acciones necesitan además de la sesión: los casos de uso que arman solicitudes con el motor. */
export type LocalApp = SaldoSession & {
  openAccount(command: OpenAccount): Promise<Result<OpenedAccount>>
  recordOpening(command: RecordOpening): Promise<Result<OpenedAccount>>
  confirmReview(reviewId: string): Promise<Result<ResolvedReview>>
}

const unavailable = async () => fail('unavailable')

/**
 * Todavía no existe el adaptador de la sesión local. Hasta que se conecte, todo responde "no disponible":
 * el modo local nunca muestra ni recibe los datos de la demostración.
 */
const disconnected: LocalApp = {
  reader: {
    accounts: unavailable,
    account: unavailable,
    entry: unavailable,
    entryDetail: unavailable,
    operationBasis: unavailable,
    quoteBasis: unavailable,
    recorded: unavailable,
    movements: unavailable,
    overview: unavailable,
  },
  ledger: {
    post: unavailable,
    reverse: unavailable,
    classify: unavailable,
    openAccount: unavailable,
    recordOpening: unavailable,
    closeAccount: unavailable,
  },
  reviews: { enqueue: unavailable, resolve: unavailable, list: unavailable, get: unavailable },
  categories: { list: unavailable, create: unavailable, rename: unavailable, archive: unavailable },
  openAccount: unavailable,
  recordOpening: unavailable,
  confirmReview: unavailable,
}

/**
 * Sesión con escritura. `null` en la demostración, que es de solo lectura.
 * Junto con `getReader`, es el único punto donde la interfaz obtiene datos.
 */
export function getSession(): LocalApp | null {
  return getMode() === 'local' ? disconnected : null
}

/** `escenario` solo existe en la demostración, para revisar estados con datos sintéticos. */
export function getReader(params: Record<string, string | string[] | undefined> = {}): LedgerReader {
  const session = getSession()
  if (session) return session.reader
  return demoReader(SCENARIOS.find((scenario) => scenario === first(params.escenario)) ?? 'normal')
}
