import { civilDate } from '@/application/dates'
import { readOverview, readTrend } from '@/application/overview'
import type { SaldoSession } from '@/application/ports'
import type { RecordOperation } from '@/contracts'
import { addDays } from '@/domain/credit/calendar'
import { manual, type TestDatabase, user } from '../db/harness'

/** Las cuentas se abren antes del mes en curso; los movimientos son de hoy, para que entren en el resumen del mes. */
export const OPENED_ON = '2026-01-02'
export const TODAY = civilDate(new Date())
export const daysAgo = (days: number) => addDays(TODAY, -days)

/** Lo que recibe una pantalla: los casos de uso sobre las RPC reales. */
export async function sessionFor(db: TestDatabase, subject: string) {
  await db.provision(subject)
  const ledger = db.ledger(user(subject))
  const session: SaldoSession = {
    reader: { ...ledger, overview: () => readOverview(ledger), trend: (query) => readTrend(query, ledger) },
    ledger,
    reviews: ledger.reviews,
    categories: ledger.categories,
    cards: ledger.cards,
    planning: ledger.planning,
    imports: ledger.imports,
  }
  return { ...session, review: session.reviews }
}

type Details = RecordOperation extends infer O
  ? O extends RecordOperation
    ? Omit<O, 'idempotency' | 'occurredOn' | 'postedOn' | 'description' | 'fxQuotes'>
    : never
  : never

/** Una operación como la envía un formulario: sin cotizaciones, que la aplicación completa con las oficiales. */
export const operationOf = (details: Details, on = TODAY) =>
  ({
    idempotency: manual(),
    occurredOn: on,
    postedOn: on,
    description: 'Movimiento sintético',
    fxQuotes: [],
    ...details,
  }) as RecordOperation
