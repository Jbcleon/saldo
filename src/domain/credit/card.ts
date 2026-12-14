import type {
  CalendarDate,
  CardBasis,
  CardSummary,
  GapReason,
  MeasuredMoney,
  Money,
  Result,
  Statement,
} from '@/contracts'
import { attempt, Fault } from '../fault'
import { minorOf, moneyOf } from '../money/money'
import { addDays, monthsAfter, nextOnDay } from './calendar'
import { installmentsOf, type ScheduledInstallment } from './installments'

/**
 * El emisor puede cerrar algunos días antes o después de lo habitual. Una cuota pertenece a un estado de cuenta si su
 * cierre esperado cae hasta medio período después del cierre real.
 */
const HALF_PERIOD = 15
const within = (closingOn: CalendarDate) => addDays(closingOn, HALF_PERIOD)

const max = (a: bigint, b: bigint) => (a > b ? a : b)
const min = (a: bigint, b: bigint) => (a < b ? a : b)
const sum = (items: readonly ScheduledInstallment[]) => items.reduce((total, item) => total + minorOf(item.amount), 0n)
const unknown = (reason: GapReason): MeasuredMoney => ({ state: 'unknown', reasons: [reason] })

function statementState(
  { total, dueOn }: Pick<Statement, 'total' | 'dueOn'>,
  paid: bigint,
  today: CalendarDate,
): NonNullable<CardSummary['statement']>['state'] {
  if (paid === minorOf(total)) return 'paid'
  if (dueOn < today) return 'overdue'
  return paid > 0n ? 'partially_paid' : 'unpaid'
}

/**
 * Situación de una tarjeta a partir del ledger y de lo que informó el emisor. No cambia la deuda ni imputa pagos en el
 * ledger: solo reparte la deuda por cuándo se cobra.
 *
 * Los pagos posteriores al cierre se descuentan del último estado de cuenta, que ya incluye lo impago de los anteriores;
 * lo que exceda rebaja el siguiente.
 */
export const cardSummary = (basis: CardBasis): Result<CardSummary> =>
  attempt(() => {
    const { today, account, name, institution, terms, statement, sinceClosing, plans } = basis
    if (account.productKind !== 'credit_card' || (statement === null) !== (sinceClosing === null)) {
      throw new Fault('invalid_input', 'card_basis')
    }
    const money = (minor: bigint) => moneyOf(account.unit, minor)
    const read = (value: Money) => {
      if (value.unit !== account.unit) throw new Fault('unit_mismatch', 'card')
      return minorOf(value)
    }
    const measured = (minor: bigint, reasons: GapReason[]): MeasuredMoney =>
      reasons.length === 0
        ? { state: 'known', value: money(minor) }
        : { state: 'estimated', value: money(minor), reasons }

    const owed = -read(account.quantity)
    const opening = (value: () => MeasuredMoney) => (account.openingKnown ? value() : unknown('opening_unknown'))
    const limit = terms?.creditLimit == null ? null : read(terms.creditLimit)

    const schedule = plans.flatMap((plan) => {
      read(plan.amount)
      return installmentsOf(plan, terms).map((item) => ({ item, postedOn: plan.postedOn }))
    })
    const after = (cut: CalendarDate) => schedule.filter(({ item }) => item.closingOn > cut)
    // Si hay devoluciones, solo el emisor sabe qué cuotas cambian.
    const refunds: GapReason[] = plans.some(({ refunded }) => refunded) ? ['pending_review'] : []

    // Hasta aquí todo está facturado. Sin estado de cuenta solo se sabe que un cierre anterior a hoy ya ocurrió.
    const cut = statement === null ? addDays(today, -1) : within(statement.closingOn)
    const closingDay = terms?.closingDay ?? null
    const nextClosingOn = closingDay === null ? null : nextOnDay(cut, closingDay)
    const dueFor = (closingOn: CalendarDate) => (terms?.dueDay == null ? null : nextOnDay(closingOn, terms.dueDay))
    const later = nextClosingOn === null ? null : sum(after(within(nextClosingOn)).map(({ item }) => item))

    const estimate: GapReason[] = ['issuer_unconfirmed', ...refunds]
    let billed: MeasuredMoney = unknown('not_tracked')
    let next: MeasuredMoney = unknown('not_tracked')
    let reported: CardSummary['statement'] = null
    if (statement !== null && sinceClosing !== null) {
      const total = read(statement.total)
      // Un pago del día del cierre que el emisor no alcanzó a descontar cuenta como posterior. Sin respuesta se supone que sí
      // lo descontó: muestra la deuda mayor, y como estimación.
      const { onClosing } = sinceClosing
      const late = onClosing.reduce((sum, { amount, answer }) => sum + (answer === 'excluded' ? read(amount) : 0n), 0n)
      const unanswered: GapReason[] = onClosing.some(({ answer }) => answer === null) ? ['pending_review'] : []
      const payments = read(sinceClosing.payments) + late
      const owedAtClosing = -read(sinceClosing.quantityAtClosing) + late
      const paid = min(payments, total)
      // Cuotas que al cierre todavía no se cobraban, de compras que ya estaban en la deuda.
      const deferred = sum(
        after(cut)
          .filter(({ postedOn }) => postedOn <= statement.closingOn)
          .map(({ item }) => item),
      )
      billed = measured(total - paid, unanswered)
      reported = {
        ...statement,
        state: statementState(statement, paid, today),
        paid: money(paid),
        outstanding: money(total - paid),
        difference: opening(() =>
          measured(total - (owedAtClosing - deferred), [...new Set([...refunds, ...unanswered])]),
        ),
        onClosing,
      }
      if (nextClosingOn !== null && later !== null) {
        // Cargos y abonos desde el cierre, sin los pagos. No depende de la apertura.
        const charges = owed - owedAtClosing + payments
        const outdated: GapReason[] = nextClosingOn < today ? ['source_outdated'] : []
        next = measured(charges + deferred - later - max(payments - total, 0n), [
          ...new Set([...estimate, ...unanswered, ...outdated]),
        ])
      }
    }

    const upcoming = new Map<CalendarDate, ScheduledInstallment[]>()
    // Una compra posterior al cierre no pudo facturarse en él, aunque su primera cuota se esperara para esos días.
    const pending = schedule.filter(
      ({ item, postedOn }) => item.closingOn > cut || (statement !== null && postedOn > statement.closingOn),
    )
    for (const { item } of pending) {
      let closingOn = item.closingOn
      if (nextClosingOn !== null && closingDay !== null) {
        let months = 0
        do closingOn = monthsAfter(nextClosingOn, months++, closingDay)
        while (item.closingOn > within(closingOn))
      }
      upcoming.set(closingOn, [...(upcoming.get(closingOn) ?? []), item])
    }

    return {
      accountId: account.accountId,
      name,
      institution,
      status: account.status,
      terms,
      debt: opening(() => measured(owed, [])),
      available:
        limit === null
          ? unknown('not_tracked')
          : opening(() => measured(limit - max(owed, 0n), ['issuer_unconfirmed'])),
      statement: reported,
      nextClosingOn,
      nextDueOn: nextClosingOn === null ? null : dueFor(nextClosingOn),
      billed,
      next,
      future: later === null ? unknown('not_tracked') : measured(later, estimate),
      upcoming: [...upcoming]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([closingOn, items]) => ({
          closingOn,
          dueOn: dueFor(closingOn),
          total: money(sum(items)),
          installments: items.map(({ closingOn: _, ...item }) => item),
        })),
    }
  })
