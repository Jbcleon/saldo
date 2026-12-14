import type { Planning } from '@/application/planning'
import type {
  CalendarDate,
  MeasuredMoney,
  ObligationRef,
  OccurrenceView,
  UnitCode,
  UnlinkedMovement,
} from '@/contracts'
import { pendingInstallments } from '@/domain/planning'

export type AgendaStatus = OccurrenceView['state']

export type AgendaItem = {
  key: string
  on: CalendarDate
  label: string
  status: AgendaStatus
  amount: MeasuredMoney
  income: boolean
  /** Hay un movimiento sin vincular del mismo importe: mientras no se vincule puede contarse dos veces. */
  possiblyPaid: boolean
} & (
  | {
      kind: 'recurrence'
      recurrenceId: string
      expectedOn: CalendarDate
      /** La de la recurrencia, que no cambia: en ella se confirma aunque el importe sea desconocido. */
      unit: UnitCode
      candidates: UnlinkedMovement[]
    }
  | { kind: 'loan' | 'card'; accountId: string }
)

const refKey = (ref: ObligationRef) =>
  ref.kind === 'recurrence' ? `${ref.recurrenceId}-${ref.expectedOn}` : `${ref.accountId}-${ref.number}`

/** Cronología de ocurrencias, cuotas de créditos y pagos de tarjeta hasta el fin del horizonte. */
export function agendaOf(
  { basis, availability, occurrences }: Pick<Planning, 'basis' | 'availability' | 'occurrences'>,
  accountNames: ReadonlyMap<string, string>,
): AgendaItem[] {
  const { today, until } = availability
  const name = (id: string) => accountNames.get(id) ?? 'Cuenta'
  const possibly = new Set(availability.possiblyPaid.map(refKey))
  const movements = new Map(basis.movements.map((movement) => [movement.entryId, movement]))

  const units = new Map(basis.recurrences.map(({ id, versions }) => [id, versions[0]?.unit]))

  const recurring = occurrences.map((occurrence): AgendaItem => {
    const { recurrenceId, expectedOn } = occurrence
    const key = `${recurrenceId}-${expectedOn}`
    return {
      kind: 'recurrence',
      key,
      recurrenceId,
      expectedOn,
      unit: units.get(recurrenceId) ?? 'CLP',
      on: occurrence.date,
      label: occurrence.description,
      status: occurrence.state,
      amount: occurrence.amount,
      income: occurrence.kind === 'income',
      possiblyPaid: possibly.has(key),
      candidates: occurrence.candidates.flatMap(({ entryId }) => movements.get(entryId) ?? []),
    }
  })

  const loans = basis.loans.flatMap((schedule) =>
    pendingInstallments(schedule)
      .filter(({ dueOn }) => dueOn <= until)
      .map(({ number, dueOn, total }): AgendaItem => {
        const key = `${schedule.accountId}-${number}`
        return {
          kind: 'loan',
          key,
          accountId: schedule.accountId,
          on: dueOn,
          label: `${name(schedule.accountId)}, cuota ${number}`,
          status: dueOn < today ? 'review' : 'expected',
          amount: { state: 'known', value: total },
          income: false,
          possiblyPaid: possibly.has(key),
        }
      }),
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
        status: dueOn < today ? 'review' : 'expected',
        amount,
        income: false,
        possiblyPaid: false,
      }),
    )

  return [...recurring, ...loans, ...cards].sort((a, b) => a.on.localeCompare(b.on) || a.label.localeCompare(b.label))
}
