import {
  type AccountId,
  type FxQuote,
  type GapReason,
  type MeasuredMoney,
  type Money,
  type Posting,
  type Result,
  SYSTEM_ACCOUNT_ROLES,
  type SystemAccountRole,
  type UnitCode,
} from '@/contracts'
import { attempt, Fault } from '../fault'
import { convert, minorOf, moneyOf } from '../money/money'
import { addPosting, EMPTY, type Position } from './position'

type Entry = { readonly bookUnit: UnitCode; readonly postings: readonly Posting[] }

export type Balances = {
  readonly accounts: ReadonlyMap<AccountId, Position>
  /** Valor contable de cada cuenta nominal: débito positivo, crédito negativo. */
  readonly system: Readonly<Record<SystemAccountRole, bigint>>
}

/** El saldo es la suma de las partidas. No existe otra forma de obtenerlo. */
export const balancesOf = (entries: Iterable<Entry>, bookUnit: UnitCode): Result<Balances> =>
  attempt(() => {
    const accounts = new Map<AccountId, Position>()
    const system = Object.fromEntries(SYSTEM_ACCOUNT_ROLES.map((role) => [role, 0n])) as Record<
      SystemAccountRole,
      bigint
    >
    for (const entry of entries) {
      if (entry.bookUnit !== bookUnit) throw new Fault('unit_mismatch', entry.bookUnit)
      for (const posting of entry.postings) {
        const { account } = posting
        if (account.kind === 'opening') throw new Fault('invalid_input', 'unresolved_opening')
        if (account.kind === 'system') system[account.role] += minorOf(posting.bookAmount)
        else accounts.set(account.id, addPosting(accounts.get(account.id) ?? EMPTY, posting))
      }
    }
    return { accounts, system }
  })

/** Resultado del período. Las diferencias de cambio realizadas van aparte de los ingresos y gastos ordinarios. */
export const resultOf = (
  { system }: Balances,
  bookUnit: UnitCode,
): Result<Record<'income' | 'expense' | 'fxRealized', Money>> =>
  attempt(() => ({
    income: moneyOf(bookUnit, -system.income),
    expense: moneyOf(bookUnit, system.expense + system.fees + system.interest),
    fxRealized: moneyOf(bookUnit, -(system.fx_gain + system.fx_loss)),
  }))

const known = (value: Money): MeasuredMoney => ({ state: 'known', value })
const unknown = (reason: GapReason): MeasuredMoney => ({ state: 'unknown', reasons: [reason] })

export type Valuation = { readonly value: MeasuredMoney; readonly unrealized: MeasuredMoney }

/**
 * Valoriza un saldo vigente a la tasa del día. La diferencia no realizada solo existe aquí: nunca genera asientos y,
 * sin tasa o sin apertura, es desconocida.
 */
export const valuate = (
  position: Position | null,
  unit: UnitCode,
  bookUnit: UnitCode,
  fx: FxQuote | null,
): Result<Valuation> =>
  attempt(() => {
    if (position === null) return { value: unknown('opening_unknown'), unrealized: unknown('opening_unknown') }
    const amount = moneyOf(unit, position.quantity)
    if (unit === bookUnit) return { value: known(amount), unrealized: known(moneyOf(bookUnit, 0n)) }
    if (fx === null) return { value: unknown('fx_missing'), unrealized: unknown('fx_missing') }
    if (fx.quote !== bookUnit) throw new Fault('fx_mismatch', `${unit}/${fx.quote}`)
    const value = convert(amount, fx)
    return { value: known(value), unrealized: known(moneyOf(bookUnit, minorOf(value) - position.cost)) }
  })

/**
 * Suma con cobertura: si falta una parte, el total es una estimación con sus motivos; si faltan todas, es desconocido.
 * Sin elementos, el total es cero y conocido.
 */
export const sumMeasured = (parts: readonly MeasuredMoney[], unit: UnitCode): Result<MeasuredMoney> =>
  attempt(() => {
    const values = parts.flatMap((part) => (part.state === 'unknown' ? [] : [part.value]))
    const reasons = [...new Set(parts.flatMap((part) => (part.state === 'known' ? [] : part.reasons)))]
    if (values.some((value) => value.unit !== unit)) throw new Fault('unit_mismatch')
    if (parts.length > 0 && values.length === 0) return { state: 'unknown', reasons }
    const value = moneyOf(
      unit,
      values.reduce((sum, money) => sum + minorOf(money), 0n),
    )
    return reasons.length === 0 ? known(value) : { state: 'estimated', value, reasons }
  })
