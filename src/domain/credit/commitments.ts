import {
  type AccountSummary,
  type CalendarDate,
  type CardSummary,
  type Commitment,
  type Commitments,
  type GapReason,
  type MeasuredAggregateMoney,
  type MeasuredMoney,
  PRODUCT_CLASS,
  type Result,
  type UnitCode,
} from '@/contracts'
import { attempt, Fault } from '../fault'
import { sumMeasured } from '../ledger'
import { minorOf, moneyOf } from '../money/money'
import { monthsAfter } from './calendar'

const minorIn = (measured: MeasuredMoney) => (measured.state === 'unknown' ? null : minorOf(measured.value))

/** Reparte la deuda de una tarjeta en los pagos con que se cobra. Un saldo a favor no es un compromiso. */
export function cardCommitments(card: CardSummary, unit: UnitCode): Commitment[] {
  const { accountId, name: accountName, statement, billed, next, future, debt, nextClosingOn, nextDueOn } = card
  const items: Commitment[] = []
  const add = (kind: Commitment['kind'], dueOn: CalendarDate | null, amount: MeasuredMoney, overdue = false) => {
    const minor = minorIn(amount)
    if (minor === null || minor > 0n) items.push({ accountId, accountName, kind, dueOn, overdue, unit, amount })
  }
  if (billed.state !== 'unknown') add('statement', statement?.dueOn ?? null, billed, statement?.state === 'overdue')
  if (next.state !== 'unknown') add('next_statement', nextDueOn, next)
  if (future.state !== 'unknown' && nextClosingOn !== null) {
    const reasons: GapReason[] = future.state === 'estimated' ? future.reasons : ['issuer_unconfirmed']
    for (const { closingOn, dueOn, total } of card.upcoming) {
      if (closingOn > nextClosingOn) add('installments', dueOn, { state: 'estimated', value: total, reasons })
    }
  }
  // Lo que la tarjeta debe y no se pudo ubicar en ningún estado de cuenta.
  const parts = [billed, next, future]
  if (parts.some(({ state }) => state === 'unknown')) {
    const owed = minorIn(debt)
    const placed = parts.reduce((sum, part) => sum + (minorIn(part) ?? 0n), 0n)
    if (owed === null || placed === 0n) add('undated', null, debt)
    else {
      const value = moneyOf(unit, owed - placed)
      add('undated', null, { state: 'estimated', value, reasons: ['issuer_unconfirmed'] })
    }
  }
  return items
}

/**
 * Ubica en el calendario lo que ya se debe. No proyecta compras ni ingresos, no supone fechas y no cambia el ledger. Lo que
 * no se puede fechar se informa aparte, para que el total no parezca completo.
 */
export const commitmentsOf = (
  cards: readonly CardSummary[],
  accounts: readonly AccountSummary[],
  { today, until }: Pick<Commitments, 'today' | 'until'>,
): Result<Commitments> =>
  attempt(() => {
    const all = cards
      .filter(({ status }) => status === 'open')
      .flatMap((card) => {
        const account = accounts.find(({ id }) => id === card.accountId)
        if (account === undefined) throw new Fault('not_found', 'account')
        return cardCommitments(card, account.unit)
      })
    const dated = all.flatMap((item) => (item.dueOn === null ? [] : [{ ...item, dueOn: item.dueOn }]))
    const items = dated
      .filter(({ dueOn }) => dueOn <= until)
      .sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : 0))
    const undated = all.filter(({ dueOn }) => dueOn === null)
    const loans = accounts.filter(({ productKind, status, balance }) => {
      const owed = minorIn(balance)
      const isLoan = PRODUCT_CLASS[productKind] === 'liability' && productKind !== 'credit_card'
      return isLoan && status === 'open' && (owed === null || owed > 0n)
    })

    const missing: MeasuredAggregateMoney = { state: 'unknown', reasons: ['not_tracked'] }
    const sum = (parts: readonly MeasuredAggregateMoney[], unit: UnitCode) => {
      const total = sumMeasured(parts, unit)
      if (!total.ok) throw new Fault(total.error.code, total.error.detail)
      return { unit, amount: total.value }
    }
    const amountsIn = (unit: UnitCode, from: readonly Commitment[]) =>
      from.filter((item) => item.unit === unit).map(({ amount }) => amount)
    const incomplete = new Set([...undated, ...loans].map(({ unit }) => unit))
    const unitsOf = (from: readonly Commitment[]) => [...new Set(from.map(({ unit }) => unit))]
    const months = [...new Set(items.map(({ dueOn }) => monthsAfter(dueOn, 0, 1)))]

    return {
      today,
      until,
      items,
      undated,
      totals: [...new Set([...unitsOf(items), ...incomplete])].map((unit) =>
        sum([...amountsIn(unit, items), ...(incomplete.has(unit) ? [missing] : [])], unit),
      ),
      months: months.map((from) => {
        const due = items.filter(({ dueOn }) => monthsAfter(dueOn, 0, 1) === from)
        return { from, totals: unitsOf(due).map((unit) => sum(amountsIn(unit, due), unit)) }
      }),
      unscheduled: loans.map(({ id, name }) => ({ accountId: id, accountName: name })),
    }
  })
