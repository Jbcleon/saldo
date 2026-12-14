import type { Availability, CalendarDate, Money, Movement, PlanningBasis } from '@/contracts'
import { addDays } from '@/domain/credit/calendar'
import { occurrencesOf, pendingInstallments } from '@/domain/planning'

/** Lo resuelto se sigue mostrando un mes, para poder deshacerlo. */
const RECENT_DAYS = 31
/** Un cobro puede llegar tarde: se ofrecen movimientos hasta esta distancia de la fecha prevista. */
const CANDIDATE_DAYS = 15

export type AgendaStatus = 'expected' | 'unconfirmed' | 'settled' | 'skipped'

export type AgendaItem = {
  key: string
  on: CalendarDate
  label: string
  status: AgendaStatus
  /** `null` si no se conoce: nunca se muestra como cero. */
  amount: Money | null
  estimated: boolean
  income: boolean
} & (
  | { kind: 'recurrence'; recurrenceId: string; candidates: Movement[] }
  | { kind: 'loan' | 'card'; accountId: string }
)

/** Cronología de ocurrencias, cuotas de créditos y pagos de tarjeta hasta el fin del horizonte. */
export function agendaOf(
  basis: PlanningBasis,
  availability: Availability,
  movements: readonly Movement[],
  accountNames: ReadonlyMap<string, string>,
): AgendaItem[] {
  const { today, until } = availability
  const since = addDays(today, -RECENT_DAYS)
  const name = (id: string) => accountNames.get(id) ?? 'Cuenta'

  const recurring = basis.recurrences.flatMap((recurrence) =>
    occurrencesOf(recurrence, until).flatMap(({ expectedOn, terms, resolution }): AgendaItem[] => {
      if (resolution !== null && expectedOn < since) return []
      const { expected, accountId, kind } = terms
      const from = addDays(expectedOn, -CANDIDATE_DAYS)
      const to = addDays(expectedOn, CANDIDATE_DAYS)
      return [
        {
          kind: 'recurrence',
          key: `${recurrence.id}-${expectedOn}`,
          recurrenceId: recurrence.id,
          on: expectedOn,
          label: terms.description,
          status: resolution?.state ?? (expectedOn < today ? 'unconfirmed' : 'expected'),
          amount: expected.kind === 'fixed' ? expected.amount : expected.estimate,
          estimated: expected.kind === 'variable',
          income: kind === 'income',
          candidates:
            resolution === null
              ? movements.filter(
                  (m) =>
                    m.entryId !== null &&
                    m.status !== 'reversed' &&
                    m.kind === kind &&
                    m.accountId === accountId &&
                    m.occurredOn >= from &&
                    m.occurredOn <= to,
                )
              : [],
        },
      ]
    }),
  )

  const loans = basis.loans.flatMap((schedule) =>
    pendingInstallments(schedule)
      .filter(({ dueOn }) => dueOn <= until)
      .map(
        ({ number, dueOn, total }): AgendaItem => ({
          kind: 'loan',
          key: `${schedule.accountId}-${number}`,
          accountId: schedule.accountId,
          on: dueOn,
          label: `${name(schedule.accountId)}, cuota ${number}`,
          status: dueOn < today ? 'unconfirmed' : 'expected',
          amount: total,
          estimated: false,
          income: false,
        }),
      ),
  )

  const cards = availability.payments
    .filter((payment) => payment.kind === 'card')
    .map(
      ({ accountId, dueOn, amount }): AgendaItem => ({
        kind: 'card',
        key: `card-${accountId}-${dueOn}`,
        accountId,
        on: dueOn,
        label: `Pago de ${name(accountId)}`,
        status: dueOn < today ? 'unconfirmed' : 'expected',
        amount: amount.state === 'unknown' ? null : amount.value,
        estimated: amount.state === 'estimated',
        income: false,
      }),
    )

  return [...recurring, ...loans, ...cards].sort((a, b) => a.on.localeCompare(b.on) || a.label.localeCompare(b.label))
}

/** Desde qué fecha hay que leer movimientos para ofrecer candidatos. `null` si no hay nada que vincular. */
export function candidatesSince(basis: PlanningBasis, until: CalendarDate): CalendarDate | null {
  const pending = basis.recurrences.flatMap((recurrence) =>
    occurrencesOf(recurrence, until).filter(({ resolution }) => resolution === null),
  )
  const earliest = pending.map(({ expectedOn }) => expectedOn).sort()[0]
  return earliest ? addDays(earliest, -CANDIDATE_DAYS) : null
}
