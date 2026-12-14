import type {
  CalendarDate,
  Candidate,
  LoanInstallment,
  LoanSchedule,
  MeasuredMoney,
  UnlinkedMovement,
} from '@/contracts'
import { addDays } from '../credit/calendar'
import { amountOf, dateOf, isPending, type Occurrence } from './occurrences'

/** El acreedor puede registrar el pago de una cuota varios días antes o después de su vencimiento. */
const INSTALLMENT_TOLERANCE = 15

const daysBetween = (a: CalendarDate, b: CalendarDate) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000

function candidates(
  movements: readonly UnlinkedMovement[],
  matches: Pick<UnlinkedMovement, 'kind' | 'accountId'>,
  amount: MeasuredMoney,
  on: CalendarDate,
  tolerance: number,
): Candidate[] {
  const from = addDays(on, -tolerance)
  const to = addDays(on, tolerance)
  return movements
    .filter(
      ({ kind, accountId, occurredOn }) =>
        kind === matches.kind && accountId === matches.accountId && occurredOn >= from && occurredOn <= to,
    )
    .map((movement) => ({
      entryId: movement.entryId,
      // Una estimación que coincide no es evidencia.
      exact:
        amount.state === 'known' &&
        amount.value.unit === movement.amount.unit &&
        amount.value.minor === movement.amount.minor,
      distance: daysBetween(movement.occurredOn, on),
    }))
    .sort((a, b) => Number(b.exact) - Number(a.exact) || a.distance - b.distance)
    .map(({ entryId, exact }) => ({ entryId, exact }))
}

/** Movimientos que podrían cumplir una ocurrencia. Solo se proponen: el importe y la fecha no identifican un cobro. */
export const occurrenceCandidates = (occurrence: Occurrence, movements: readonly UnlinkedMovement[]): Candidate[] =>
  isPending(occurrence)
    ? candidates(movements, occurrence.terms, amountOf(occurrence), dateOf(occurrence), occurrence.terms.toleranceDays)
    : []

export const installmentCandidates = (
  { accountId }: Pick<LoanSchedule, 'accountId'>,
  { dueOn, total }: LoanInstallment,
  movements: readonly UnlinkedMovement[],
): Candidate[] =>
  candidates(
    movements,
    { kind: 'debt_payment', accountId },
    { state: 'known', value: total },
    dueOn,
    INSTALLMENT_TOLERANCE,
  )
