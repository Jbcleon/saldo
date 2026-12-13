import {
  type AccountId,
  type AppliedQuote,
  type CalendarDate,
  CalendarDateSchema,
  type EntryId,
  type FxQuote,
  type GapReason,
  type JournalEntry,
  type MeasuredAggregateMoney,
  type MeasuredMoney,
  type Money,
  type Posting,
  type Result,
  SYSTEM_ACCOUNT_ROLES,
  type SystemAccountRole,
  type UnitCode,
} from '@/contracts'
import { attempt, Fault } from '../fault'
import { aggregateOf, convert, minorOf, moneyOf } from '../money/money'
import { assertOfficialQuote, type QuoteApplicability, quoteApplicability } from '../money/quotes'
import { addPosting, EMPTY, type Position } from './position'

type Entry = {
  readonly bookUnit: UnitCode
  readonly postings: readonly Posting[]
  readonly id?: EntryId
  readonly reverses?: EntryId | null
  readonly unmeasuredFx?: readonly AccountId[] | undefined
  readonly unmeasuredUf?: readonly AccountId[] | undefined
}

export type Balances = {
  /** Sumas exactas; solo representan posiciones cuando se consulta la historia completa de las cuentas. */
  readonly accounts: ReadonlyMap<AccountId, Position>
  /** Valor contable de cada cuenta nominal: débito positivo, crédito negativo. */
  readonly system: Readonly<Record<SystemAccountRole, bigint>>
  readonly unmeasuredFx: readonly AccountId[]
  readonly unmeasuredUf: readonly AccountId[]
}

/** El saldo es la suma de las partidas. No existe otra forma de obtenerlo. */
export const balancesOf = (entries: Iterable<Entry>, bookUnit: UnitCode): Result<Balances> =>
  attempt(() => {
    const accounts = new Map<AccountId, Position>()
    const history = [...entries]
    const ids = new Set(history.flatMap((entry) => (entry.id === undefined ? [] : [entry.id])))
    const reversed = new Set(
      history.flatMap((entry) => (entry.reverses === undefined || entry.reverses === null ? [] : [entry.reverses])),
    )
    const unmeasuredFx = new Set<AccountId>()
    const unmeasuredUf = new Set<AccountId>()
    const system = Object.fromEntries(SYSTEM_ACCOUNT_ROLES.map((role) => [role, 0n])) as Record<
      SystemAccountRole,
      bigint
    >
    for (const entry of history) {
      if (entry.bookUnit !== bookUnit) throw new Fault('unit_mismatch', entry.bookUnit)
      for (const posting of entry.postings) {
        const { account } = posting
        if (account.kind === 'opening') throw new Fault('invalid_input', 'unresolved_opening')
        if (account.kind === 'system') system[account.role] += minorOf(posting.bookAmount)
        else accounts.set(account.id, addPosting(accounts.get(account.id) ?? EMPTY, posting))
      }
      const canceled =
        (entry.id !== undefined && reversed.has(entry.id)) ||
        (entry.reverses !== undefined && entry.reverses !== null && ids.has(entry.reverses))
      if (!canceled) {
        const foreign = entry.postings.filter((p) => p.account.kind === 'account' && p.amount.unit !== bookUnit)
        // Historia anterior sin cobertura explícita no acredita un costo conocido.
        for (const id of entry.unmeasuredFx ??
          foreign.flatMap((p) => (p.account.kind === 'account' && p.amount.unit !== 'CLF' ? [p.account.id] : [])))
          unmeasuredFx.add(id)
        for (const id of entry.unmeasuredUf ??
          foreign.flatMap((p) => (p.account.kind === 'account' && p.amount.unit === 'CLF' ? [p.account.id] : [])))
          unmeasuredUf.add(id)
      }
    }
    return { accounts, system, unmeasuredFx: [...unmeasuredFx], unmeasuredUf: [...unmeasuredUf] }
  })

/** Resultado del período. Las diferencias de cambio realizadas van aparte de los ingresos y gastos ordinarios. */
export const resultOf = (
  { system, unmeasuredFx, unmeasuredUf }: Balances,
  bookUnit: UnitCode,
): Result<Record<'income' | 'expense' | 'fxRealized' | 'ufRealized' | 'ufRounding', MeasuredAggregateMoney>> =>
  attempt(() => ({
    income: { state: 'known', value: aggregateOf(bookUnit, -system.income) },
    expense: {
      state: 'known',
      value: aggregateOf(bookUnit, system.expense + system.fees + system.interest + system.insurance),
    },
    fxRealized:
      unmeasuredFx.length > 0
        ? unknown('opening_unknown')
        : { state: 'known', value: aggregateOf(bookUnit, -(system.fx_gain + system.fx_loss)) },
    ufRealized:
      unmeasuredUf.length > 0
        ? unknown('opening_unknown')
        : { state: 'known', value: aggregateOf(bookUnit, -(system.uf_gain + system.uf_loss)) },
    // No depende del costo del saldo: se conoce aunque la apertura sea desconocida.
    ufRounding: { state: 'known', value: aggregateOf(bookUnit, -(system.rounding_gain + system.rounding_loss)) },
  }))

const known = (value: Money): MeasuredMoney => ({ state: 'known', value })
const unknown = (reason: GapReason): MeasuredMoney => ({ state: 'unknown', reasons: [reason] })

export type Valuation = {
  readonly value: MeasuredMoney
  readonly unrealized: MeasuredMoney
  readonly fxUnrealized: MeasuredMoney
  readonly ufUnrealized: MeasuredMoney
  /** Cotización usada, o `null` si no se necesitó o no era aplicable. */
  readonly quote: AppliedQuote | null
  readonly asOf: CalendarDate
}

/**
 * Valoriza un saldo vigente a la tasa del día. La diferencia no realizada solo existe aquí: nunca genera asientos y,
 * sin tasa o sin apertura, es desconocida.
 */
export const valuate = (
  position: Position | null,
  unit: UnitCode,
  bookUnit: UnitCode,
  fx: FxQuote | null,
  on: CalendarDate,
  officialQuotes: readonly FxQuote[] = [],
): Result<Valuation> =>
  attempt(() => {
    if (!CalendarDateSchema.safeParse(on).success) throw new Fault('invalid_input', 'valuation_date')
    const result = (value: MeasuredMoney, unrealized: MeasuredMoney, quote: AppliedQuote | null = null): Valuation => ({
      value,
      unrealized,
      quote,
      asOf: on,
      fxUnrealized: unit === 'CLF' ? known(moneyOf(bookUnit, 0n)) : unrealized,
      ufUnrealized: unit === 'CLF' ? unrealized : known(moneyOf(bookUnit, 0n)),
    })
    if (position === null) return result(unknown('opening_unknown'), unknown('opening_unknown'))
    const amount = moneyOf(unit, position.quantity)
    if (unit === bookUnit) return result(known(amount), known(moneyOf(bookUnit, 0n)))
    if (fx === null) return result(unknown('fx_missing'), unknown('fx_missing'))
    if (fx.quote !== bookUnit) throw new Fault('fx_mismatch', `${unit}/${fx.quote}`)
    let role: QuoteApplicability
    try {
      role = quoteApplicability(fx, on)
      assertOfficialQuote(fx, officialQuotes)
    } catch (error) {
      if (!(error instanceof Fault) || error.code !== 'review_required') throw error
      return result(unknown('source_outdated'), unknown('source_outdated'))
    }
    const value = convert(amount, fx)
    const unrealized = moneyOf(bookUnit, minorOf(value) - position.cost)
    const applied: AppliedQuote = { quote: fx, role }
    if (role === 'reference')
      return result(
        { state: 'estimated', value, reasons: ['reference_quote'] },
        { state: 'estimated', value: unrealized, reasons: ['reference_quote'] },
        applied,
      )
    return result(known(value), known(unrealized), applied)
  })

/**
 * Cotizaciones distintas que usó un asiento, para mostrar su fecha y procedencia. Una reversión conserva las del original
 * y se juzgan con la fecha de ese hecho, no con la de la reversión.
 */
export function appliedQuotes(
  { postings }: Pick<JournalEntry, 'postings'>,
  { occurredOn }: Pick<JournalEntry, 'occurredOn'>,
): AppliedQuote[] {
  const distinct = new Map(postings.flatMap(({ fx }) => (fx === null ? [] : [[fx.base, fx] as const])))
  return [...distinct.values()].map((quote) => ({
    quote,
    role: quote.source === 'official' && quote.date < occurredOn ? 'reference' : 'current',
  }))
}

/**
 * Suma con cobertura: si falta una parte, el total es una estimación con sus motivos; si faltan todas, es desconocido.
 * Sin elementos, el total es cero y conocido.
 */
export const sumMeasured = (parts: readonly MeasuredAggregateMoney[], unit: UnitCode): Result<MeasuredAggregateMoney> =>
  attempt(() => {
    const values = parts.flatMap((part) => (part.state === 'unknown' ? [] : [part.value]))
    const reasons = [...new Set(parts.flatMap((part) => (part.state === 'known' ? [] : part.reasons)))]
    if (values.some((value) => value.unit !== unit)) throw new Fault('unit_mismatch')
    if (parts.length > 0 && values.length === 0) return { state: 'unknown', reasons }
    const value = aggregateOf(
      unit,
      values.reduce((sum, money) => sum + minorOf(money), 0n),
    )
    return reasons.length === 0 ? known(value) : { state: 'estimated', value, reasons }
  })
