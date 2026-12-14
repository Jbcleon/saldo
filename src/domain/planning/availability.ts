import {
  type AccountId,
  type AccountPosition,
  type Availability,
  type CalendarDate,
  type CardSummary,
  type GapReason,
  type Goal,
  type LoanSchedule,
  type MeasuredAggregateMoney,
  type MeasuredMoney,
  type Money,
  type ObligationRef,
  type PlannedPayment,
  PRODUCT_CLASS,
  type Recurrence,
  type Result,
  type UnitCode,
  type UnlinkedMovement,
} from '@/contracts'
import { cardCommitments, firstClosing } from '../credit'
import { nextOnDay } from '../credit/calendar'
import { attempt, Fault } from '../fault'
import { sumMeasured } from '../ledger'
import { aggregateOf, minorOf, moneyOf } from '../money'
import { installmentCandidates, occurrenceCandidates } from './candidates'
import { isLiquidKind } from './liquid'
import { pendingInstallments } from './loans'
import { bookValue, minorIn, reasonsOf, unwrap, type ValuationInput } from './measure'
import { amountOf, dateOf, isPending, occurrencesDue } from './occurrences'

export type AvailabilityInput = ValuationInput & {
  readonly until: CalendarDate
  /** Ya valorizado por el resumen: aquí no se vuelve a calcular. */
  readonly liquid: MeasuredAggregateMoney
  readonly accounts: readonly AccountPosition[]
  readonly cards: readonly CardSummary[]
  readonly recurrences: readonly Recurrence[]
  readonly loans: readonly LoanSchedule[]
  readonly goals: readonly Goal[]
  readonly movements: readonly UnlinkedMovement[]
}

const MISSING: MeasuredMoney = { state: 'unknown', reasons: ['not_tracked'] }
const UNCONFIRMED: MeasuredMoney = { state: 'unknown', reasons: ['pending_review'] }

const opposite = (measured: MeasuredAggregateMoney): MeasuredAggregateMoney =>
  measured.state === 'unknown'
    ? measured
    : { ...measured, value: aggregateOf(measured.value.unit, -BigInt(measured.value.minor)) }

type Owed = Omit<PlannedPayment, 'covered'>

/** Por recurrencia o cuota, de la fecha prevista más antigua a la más reciente. */
const byDate = (a: ObligationRef, b: ObligationRef) => compare(a.expectedOn, b.expectedOn)
const compare = (a: CalendarDate, b: CalendarDate) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * Dinero libre hasta `until`. Solo lee: no registra, no vincula y no reserva nada. Las reglas están en `AvailabilitySchema`.
 */
export const availabilityOf = (input: AvailabilityInput): Result<Availability> =>
  attempt(() => {
    const { today, until, bookUnit, liquid, accounts, cards, recurrences, loans, goals, movements } = input
    if (until < today) throw new Fault('invalid_input', 'period')
    const accountOf = (id: AccountId) => {
      const account = accounts.find(({ accountId }) => accountId === id)
      if (account === undefined) throw new Fault('not_found', 'account')
      return account
    }
    const sum = (parts: readonly MeasuredAggregateMoney[]) => unwrap(sumMeasured(parts, bookUnit))

    const inBook = (amount: MeasuredMoney, on: CalendarDate = today) => bookValue(amount, on, input)

    const owed: Owed[] = []
    /** Lo que falta para que el total sea completo, sin importe que sumar. */
    const gaps: MeasuredMoney[] = []
    const undated: Availability['undated'] = []
    const unconfirmed: ObligationRef[] = []
    const possiblyPaid: ObligationRef[] = []
    const add = (payment: Omit<Owed, 'bookAmount'>) =>
      owed.push({ ...payment, bookAmount: inBook(payment.amount, payment.dueOn) })
    const postpone = (item: Availability['undated'][number]) => {
      undated.push(item)
      gaps.push(MISSING)
    }

    const openCards = cards.filter(({ status }) => status === 'open')
    for (const card of openCards) {
      const { accountId } = card
      for (const { dueOn, amount } of cardCommitments(card, accountOf(accountId).unit)) {
        if (dueOn === null) postpone({ accountId, ref: null, amount })
        else if (dueOn <= until) add({ kind: 'card', ref: null, accountId, description: null, dueOn, amount })
      }
    }

    const incomes: Availability['incomes'] = []
    const incomeGaps: MeasuredMoney[] = []
    for (const occurrence of recurrences.flatMap((recurrence) => occurrencesDue(recurrence, until))) {
      if (!isPending(occurrence)) continue
      const { recurrenceId, expectedOn, terms } = occurrence
      const { accountId, description } = terms
      const ref = { kind: 'recurrence' as const, recurrenceId, expectedOn }
      const missing = terms.kind === 'income' ? incomeGaps : gaps
      const date = dateOf(occurrence)
      const matched = occurrenceCandidates(occurrence, movements).some(({ exact }) => exact)
      if (matched) possiblyPaid.push(ref)
      if (date < today) {
        unconfirmed.push(ref)
        missing.push(UNCONFIRMED)
        continue
      }
      const amount = amountOf(occurrence)
      if (terms.kind === 'income') {
        incomes.push({ ref, accountId, description, date, amount, bookAmount: inBook(amount, date) })
        if (matched) missing.push(UNCONFIRMED)
        continue
      }
      const card = cards.find((candidate) => candidate.accountId === accountId)
      const dueOn = card === undefined ? date : dueWithCard(date, card)
      if (dueOn === null) postpone({ accountId, ref, amount })
      else if (dueOn <= until) {
        add({ kind: 'recurrence', ref, accountId, description, dueOn, amount })
        if (matched) missing.push(UNCONFIRMED)
      }
    }

    const scheduled = new Set<AccountId>()
    const openLoans = loans.filter(({ accountId }) => accountOf(accountId).status === 'open')
    for (const loan of openLoans) {
      const { accountId } = loan
      for (const installment of pendingInstallments(loan)) {
        const { number, dueOn, total } = installment
        scheduled.add(accountId)
        if (dueOn > until) continue
        const ref = { kind: 'loan' as const, accountId, number, expectedOn: dueOn }
        const matched = installmentCandidates(loan, installment, movements).some(({ exact }) => exact)
        if (matched) possiblyPaid.push(ref)
        if (dueOn < today) unconfirmed.push(ref)
        else add({ kind: 'loan', ref, accountId, description: null, dueOn, amount: { state: 'known', value: total } })
        if (matched || dueOn < today) gaps.push(UNCONFIRMED)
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

    const reserves = goals.flatMap(({ id, covers, reserves: own }) =>
      own.map(({ accountId, amount }) => ({ goalId: id, covers, account: accountOf(accountId), amount })),
    )
    const liquidReserves = reserves
      .filter(({ account }) => isLiquidKind(account.productKind))
      .map(({ goalId, covers, account: { accountId }, amount: value }) => {
        const amount: MeasuredMoney = { state: 'known', value }
        return { covers, part: { goalId, accountId, amount, bookAmount: inBook(amount) } }
      })
    const reserved = sum(liquidReserves.map(({ part }) => part.bookAmount))
    const { covered, payments } = coveredBy(
      liquidReserves.map(({ covers, part }) => ({ covers, value: part.bookAmount })),
      // Una reserva cubre primero lo que vence antes.
      owed.sort((a, b) => compare(a.dueOn, b.dueOn)),
      bookUnit,
    )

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
        ? sum([...incomes.map(({ bookAmount }) => bookAmount), ...incomeGaps])
        : MISSING,
      liquidAccounts: accounts
        .filter(({ productKind }) => isLiquidKind(productKind))
        .map((account) => ({ accountId: account.accountId, ...balanceOf(account, input) })),
      liquidReserves: liquidReserves.map(({ part }) => part),
      incomes: incomes.sort((a, b) => compare(a.date, b.date)),
      payments,
      undated,
      unconfirmed: unconfirmed.sort(byDate),
      possiblyPaid: possiblyPaid.sort(byDate),
      overReserved: overReserved(reserves),
      unscheduled,
    }
  })

/** Saldo de una cuenta y su valor. Un cero conocido vale cero aunque falte la cotización. */
function balanceOf({ openingKnown, quantity }: AccountPosition, input: ValuationInput) {
  const amount: MeasuredMoney = openingKnown
    ? { state: 'known', value: quantity }
    : { state: 'unknown', reasons: ['opening_unknown'] }
  const empty = openingKnown && minorOf(quantity) === 0n
  const bookAmount: MeasuredMoney = empty
    ? { state: 'known', value: moneyOf(input.bookUnit, 0n) }
    : bookValue(amount, input.today, input)
  return { amount, bookAmount }
}

/** Vencimiento del estado de cuenta que incluiría una compra de ese día, o `null` si faltan las fechas de la tarjeta. */
function dueWithCard(on: CalendarDate, card: CardSummary): CalendarDate | null {
  const closingOn = firstClosing(on, card)
  const dueDay = card.terms?.dueDay ?? null
  return closingOn === null || dueDay === null ? null : nextOnDay(closingOn, dueDay)
}

const min = (a: bigint, b: bigint) => (a < b ? a : b)

type Reserve = { readonly covers: Goal['covers']; readonly value: MeasuredMoney }

/**
 * Parte de lo comprometido que pagan las reservas, en total y por pago. Cada una cubre como máximo su obligación, y un gasto
 * recurrente con tarjeta cubierto por su propia meta ya no lo cubre la de la tarjeta.
 */
function coveredBy(reserves: readonly Reserve[], owed: readonly Owed[], bookUnit: UnitCode) {
  const left = owed.map((payment) => ({
    payment,
    minor: minorIn(payment.bookAmount),
    covered: 0n,
    reasons: new Set(reasonsOf(payment.bookAmount)),
  }))
  const measured = (minor: bigint, reasons: ReadonlySet<GapReason>): MeasuredMoney => {
    const value = moneyOf(bookUnit, minor)
    return reasons.size === 0 ? { state: 'known', value } : { state: 'estimated', value, reasons: [...reasons] }
  }
  const all = new Set<GapReason>()
  const cover = (matches: (payment: Owed) => boolean, own: readonly Reserve[]) => {
    const reasons = own.flatMap(({ value }) => reasonsOf(value))
    let available = own.reduce((total, { value }) => total + minorIn(value), 0n)
    for (const reason of reasons) all.add(reason)
    for (const target of left.filter(({ payment }) => matches(payment))) {
      for (const reason of reasonsOf(target.payment.bookAmount)) all.add(reason)
      const part = min(available, target.minor)
      if (part === 0n) continue
      for (const reason of reasons) target.reasons.add(reason)
      target.minor -= part
      target.covered += part
      available -= part
    }
  }
  const keyOf = (covers: NonNullable<Goal['covers']>) =>
    covers.kind === 'recurrence' ? covers.recurrenceId : covers.accountId
  const paysKey = (kind: 'recurrence' | 'debt', key: string) => (payment: Owed) =>
    kind === 'debt' ? payment.accountId === key : payment.ref?.kind === 'recurrence' && payment.ref.recurrenceId === key
  for (const kind of ['recurrence', 'debt'] as const) {
    const own = reserves.flatMap(({ covers, value }) =>
      covers?.kind === kind ? [{ key: keyOf(covers), covers, value }] : [],
    )
    for (const key of new Set(own.map((reserve) => reserve.key))) {
      cover(
        paysKey(kind, key),
        own.filter((reserve) => reserve.key === key),
      )
    }
  }
  const total = left.reduce((sum, { covered }) => sum + covered, 0n)
  const value = aggregateOf(bookUnit, total)
  const covered: MeasuredAggregateMoney =
    all.size === 0 ? { state: 'known', value } : { state: 'estimated', value, reasons: [...all] }
  return {
    covered,
    payments: left.map(
      ({ payment, covered: part, reasons }): PlannedPayment => ({
        ...payment,
        covered: payment.bookAmount.state === 'unknown' ? payment.bookAmount : measured(part, reasons),
      }),
    ),
  }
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
