import {
  type AccountId,
  type AccountPosition,
  type Availability,
  type CalendarDate,
  type CardSummary,
  type FxQuote,
  type GapReason,
  type Goal,
  type LoanSchedule,
  type MeasuredAggregateMoney,
  type MeasuredMoney,
  type Money,
  type PlannedPayment,
  PRODUCT_CLASS,
  type Recurrence,
  type Result,
  type Unconfirmed,
  type UnitCode,
} from '@/contracts'
import { cardCommitments, firstClosing } from '../credit'
import { nextOnDay } from '../credit/calendar'
import { attempt, Fault } from '../fault'
import { sumMeasured, valuate } from '../ledger'
import { aggregateOf, minorOf } from '../money'
import { preferredQuote } from '../money/quotes'
import { isLiquidKind } from './liquid'
import { type Occurrence, occurrencesOf } from './occurrences'

export type AvailabilityInput = {
  readonly today: CalendarDate
  readonly until: CalendarDate
  readonly bookUnit: UnitCode
  /** Ya valorizado por el resumen: aquí no se vuelve a calcular. */
  readonly liquid: MeasuredAggregateMoney
  readonly accounts: readonly AccountPosition[]
  readonly officialQuotes: readonly FxQuote[]
  readonly cards: readonly CardSummary[]
  readonly recurrences: readonly Recurrence[]
  readonly loans: readonly LoanSchedule[]
  readonly goals: readonly Goal[]
}

const MISSING: MeasuredMoney = { state: 'unknown', reasons: ['not_tracked'] }
const UNCONFIRMED: MeasuredMoney = { state: 'unknown', reasons: ['pending_review'] }

const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Fault(result.error.code, result.error.detail)
  return result.value
}

const reasonsOf = (measured: MeasuredAggregateMoney): GapReason[] =>
  measured.state === 'known' ? [] : measured.reasons
const minorIn = (measured: MeasuredAggregateMoney) => (measured.state === 'unknown' ? 0n : BigInt(measured.value.minor))
const opposite = (measured: MeasuredAggregateMoney): MeasuredAggregateMoney =>
  measured.state === 'unknown'
    ? measured
    : { ...measured, value: aggregateOf(measured.value.unit, -BigInt(measured.value.minor)) }

/** Qué obligación paga un importe. Un gasto recurrente con tarjeta pertenece a las dos. */
type Owed = PlannedPayment & { readonly recurrenceId: string | null }

/**
 * Dinero libre hasta `until`. Solo lee: no registra, no vincula y no reserva nada. Las reglas están en `AvailabilitySchema`.
 */
export const availabilityOf = (input: AvailabilityInput): Result<Availability> =>
  attempt(() => {
    const { today, until, bookUnit, liquid, accounts, officialQuotes, cards, recurrences, loans, goals } = input
    if (until < today) throw new Fault('invalid_input', 'period')
    const accountOf = (id: AccountId) => {
      const account = accounts.find(({ accountId }) => accountId === id)
      if (account === undefined) throw new Fault('not_found', 'account')
      return account
    }
    const sum = (parts: readonly MeasuredAggregateMoney[]) => unwrap(sumMeasured(parts, bookUnit))

    /** A la tasa de hoy. Lo que todavía no ocurre puede valer otra cosa cuando llegue. */
    const inBook = (amount: MeasuredMoney, on: CalendarDate = today): MeasuredMoney => {
      if (amount.state === 'unknown') return amount
      const { unit } = amount.value
      const fx = preferredQuote(officialQuotes, unit, bookUnit) ?? null
      const position = { quantity: minorOf(amount.value), cost: 0n }
      const { value } = unwrap(valuate(position, unit, bookUnit, fx, today, officialQuotes))
      if (value.state === 'unknown') return value
      const projected: GapReason[] = unit !== bookUnit && on > today ? ['projected'] : []
      const reasons = [...new Set([...reasonsOf(amount), ...reasonsOf(value), ...projected])]
      return reasons.length === 0 ? value : { state: 'estimated', value: value.value, reasons }
    }

    const owed: Owed[] = []
    /** Lo que falta para que el total sea completo, sin importe que sumar. */
    const gaps: MeasuredMoney[] = []
    const unconfirmed: Unconfirmed[] = []
    const add = (payment: Omit<PlannedPayment, 'bookAmount'>, recurrenceId: string | null = null) =>
      owed.push({ ...payment, bookAmount: inBook(payment.amount, payment.dueOn), recurrenceId })

    const openCards = cards.filter(({ status }) => status === 'open')
    for (const card of openCards) {
      const { accountId } = card
      for (const { dueOn, amount } of cardCommitments(card, accountOf(accountId).unit)) {
        if (dueOn === null) gaps.push(MISSING)
        else if (dueOn <= until) add({ kind: 'card', accountId, description: null, dueOn, amount })
      }
    }

    const expected: MeasuredMoney[] = []
    const incomeGaps: MeasuredMoney[] = []
    for (const occurrence of recurrences.flatMap((recurrence) => occurrencesOf(recurrence, until))) {
      const { recurrenceId, expectedOn, terms, resolution } = occurrence
      if (resolution !== null) continue
      const isIncome = terms.kind === 'income'
      if (expectedOn < today) {
        unconfirmed.push({ kind: 'recurrence', recurrenceId, expectedOn })
        ;(isIncome ? incomeGaps : gaps).push(UNCONFIRMED)
        continue
      }
      const amount = expectedAmount(occurrence)
      if (isIncome) {
        expected.push(inBook(amount, expectedOn))
        continue
      }
      const { accountId, description } = terms
      const card = cards.find((candidate) => candidate.accountId === accountId)
      const dueOn = card === undefined ? expectedOn : dueWithCard(expectedOn, card)
      if (dueOn === null) gaps.push(MISSING)
      else if (dueOn <= until) add({ kind: 'recurrence', accountId, description, dueOn, amount }, recurrenceId)
    }

    const scheduled = new Set<AccountId>()
    const openLoans = loans.filter(({ accountId }) => accountOf(accountId).status === 'open')
    for (const { accountId, installments, settled } of openLoans) {
      for (const { number, dueOn, total } of installments.filter((item) => !settled.includes(item.number))) {
        scheduled.add(accountId)
        if (dueOn < today) {
          unconfirmed.push({ kind: 'loan', accountId, number, expectedOn: dueOn })
          gaps.push(UNCONFIRMED)
        } else if (dueOn <= until) {
          add({ kind: 'loan', accountId, description: null, dueOn, amount: { state: 'known', value: total } })
        }
      }
    }
    const unscheduled = accounts
      .filter(
        ({ accountId, productKind, status, openingKnown, quantity }) =>
          PRODUCT_CLASS[productKind] === 'liability' &&
          productKind !== 'credit_card' &&
          status === 'open' &&
          !scheduled.has(accountId) &&
          (!openingKnown || minorOf(quantity) < 0n),
      )
      .map(({ accountId }) => accountId)
    gaps.push(...unscheduled.map(() => MISSING))

    // Un ingreso, una tarjeta cerrada o un gasto que terminó no dicen nada sobre lo que se debe.
    const expenses = recurrences.filter(
      ({ versions, endsOn }) => (endsOn === null || endsOn >= today) && versions.some(({ kind }) => kind === 'expense'),
    )
    const tracked = openCards.length + openLoans.length + expenses.length + gaps.length > 0
    const committed = tracked ? sum([...owed.map(({ bookAmount }) => bookAmount), ...gaps]) : sum([MISSING])

    const reserves = goals.flatMap(({ covers, reserves: own }) =>
      own.map(({ accountId, amount }) => ({ covers, account: accountOf(accountId), amount })),
    )
    const liquidReserves = reserves
      .filter(({ account }) => isLiquidKind(account.productKind))
      .map(({ covers, amount }) => ({ covers, value: inBook({ state: 'known', value: amount }) }))
    const reserved = sum(liquidReserves.map(({ value }) => value))
    const covered = coveredBy(liquidReserves, owed, bookUnit)

    return {
      today,
      until,
      liquid,
      reserved,
      committed,
      covered,
      // Sin saber cuánto hay, restar lo demás daría una deuda que nadie tiene.
      free: liquid.state === 'unknown' ? liquid : sum([liquid, opposite(reserved), opposite(committed), covered]),
      expectedIncome: recurrences.some(({ versions }) => versions.some(({ kind }) => kind === 'income'))
        ? sum([...expected, ...incomeGaps])
        : MISSING,
      payments: owed
        .map(({ recurrenceId: _, ...payment }) => payment)
        .sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : 0)),
      unconfirmed: unconfirmed.sort((a, b) => (a.expectedOn < b.expectedOn ? -1 : a.expectedOn > b.expectedOn ? 1 : 0)),
      overReserved: overReserved(reserves),
      unscheduled,
    }
  })

function expectedAmount({ terms: { expected } }: Occurrence): MeasuredMoney {
  if (expected.kind === 'fixed') return { state: 'known', value: expected.amount }
  return expected.estimate === null
    ? { state: 'unknown', reasons: ['projected'] }
    : { state: 'estimated', value: expected.estimate, reasons: ['projected'] }
}

/** Vencimiento del estado de cuenta que incluiría una compra de ese día, o `null` si faltan las fechas de la tarjeta. */
function dueWithCard(on: CalendarDate, card: CardSummary): CalendarDate | null {
  const closingOn = firstClosing(on, card)
  const dueDay = card.terms?.dueDay ?? null
  return closingOn === null || dueDay === null ? null : nextOnDay(closingOn, dueDay)
}

type Reserve = { readonly covers: Goal['covers']; readonly value: MeasuredMoney }

/**
 * Parte de lo comprometido que pagan las reservas. Cada una cubre como máximo su obligación, y un gasto recurrente con
 * tarjeta cubierto por su propia meta ya no lo cubre la de la tarjeta.
 */
function coveredBy(reserves: readonly Reserve[], owed: readonly Owed[], bookUnit: UnitCode): MeasuredAggregateMoney {
  const reasons = new Set<GapReason>()
  const total = (parts: readonly MeasuredMoney[]) => {
    for (const reason of parts.flatMap(reasonsOf)) reasons.add(reason)
    return parts.reduce((all, part) => all + minorIn(part), 0n)
  }
  const left = owed.map((payment) => ({ payment, minor: minorIn(payment.bookAmount) }))
  let covered = 0n
  const cover = (matches: (payment: Owed) => boolean, available: bigint) => {
    const targets = left.filter(({ payment }) => matches(payment))
    total(targets.map(({ payment }) => payment.bookAmount))
    for (const target of targets) {
      const part = available < target.minor ? available : target.minor
      target.minor -= part
      available -= part
      covered += part
    }
  }
  const keyOf = (covers: NonNullable<Goal['covers']>) =>
    covers.kind === 'recurrence' ? covers.recurrenceId : covers.accountId
  for (const kind of ['recurrence', 'debt'] as const) {
    const own = reserves.filter(({ covers }) => covers?.kind === kind)
    for (const key of new Set(own.flatMap(({ covers }) => (covers === null ? [] : [keyOf(covers)])))) {
      const available = total(own.filter(({ covers }) => covers !== null && keyOf(covers) === key).map((r) => r.value))
      cover((payment) => (kind === 'recurrence' ? payment.recurrenceId === key : payment.accountId === key), available)
    }
  }
  const value = aggregateOf(bookUnit, covered)
  return reasons.size === 0 ? { state: 'known', value } : { state: 'estimated', value, reasons: [...reasons] }
}

/** Cuentas con más dinero apartado del que tienen. Con un saldo desconocido no se puede afirmar. */
function overReserved(reserves: readonly { account: AccountPosition; amount: Money }[]): AccountId[] {
  const totals = new Map<AccountPosition, bigint>()
  for (const { account, amount } of reserves) {
    if (amount.unit !== account.unit) throw new Fault('unit_mismatch', 'reserve')
    totals.set(account, (totals.get(account) ?? 0n) + minorOf(amount))
  }
  return [...totals]
    .filter(([{ openingKnown, quantity }, reserved]) => openingKnown && reserved > minorOf(quantity))
    .map(([{ accountId }]) => accountId)
}
