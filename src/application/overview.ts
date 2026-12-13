import {
  type AccountPosition,
  type AccountValuation,
  type AppliedQuote,
  fail,
  type MeasuredAggregateMoney,
  type MeasuredMoney,
  type Money,
  type Overview,
  type OverviewBasis,
  ok,
  type PeriodResult,
  type PeriodTotals,
  PRODUCT_CLASS,
  type ProductKind,
  type Result,
  SYSTEM_ACCOUNT_ROLES,
  type SystemAccountRole,
  type TrendQuery,
  TrendQuerySchema,
  type UnitCode,
} from '@/contracts'
import { attempt, Fault } from '@/domain/fault'
import { accountStateOf, resultOf, sumMeasured, type Valuation, valuate } from '@/domain/ledger'
import { aggregateOf, negate } from '@/domain/money'
import { preferredQuote } from '@/domain/money/quotes'
import type { OverviewSource } from './ports'

/** Dinero propio disponible de inmediato. El cupo de una tarjeta no es dinero propio. */
const LIQUID: ReadonlySet<ProductKind> = new Set(['checking', 'demand', 'cash', 'savings'])

const NOT_TRACKED: MeasuredAggregateMoney = { state: 'unknown', reasons: ['not_tracked'] }

const opposite = (measured: MeasuredAggregateMoney): MeasuredAggregateMoney =>
  measured.state === 'unknown'
    ? measured
    : { ...measured, value: aggregateOf(measured.value.unit, -BigInt(measured.value.minor)) }

const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Fault(result.error.code, result.error.detail)
  return result.value
}

/** Aplica las reglas del resultado a los totales de un período, en la unidad de contabilización. */
function periodResult(
  { from, to, system, unmeasuredFx, unmeasuredUf }: PeriodTotals,
  bookUnit: UnitCode,
): PeriodResult {
  const totals = Object.fromEntries(
    SYSTEM_ACCOUNT_ROLES.map((role) => {
      const sum = system[role]
      if (sum.unit !== bookUnit) throw new Fault('unit_mismatch', role)
      return [role, BigInt(sum.minor)]
    }),
  ) as Record<SystemAccountRole, bigint>
  const results = unwrap(resultOf({ accounts: new Map(), system: totals, unmeasuredFx, unmeasuredUf }, bookUnit))
  return {
    from,
    to,
    ...results,
    result: unwrap(sumMeasured([results.income, opposite(results.expense)], bookUnit)),
  }
}

function valuationOf(account: AccountPosition, { value, unrealized, quote }: Valuation): AccountValuation {
  // En un pasivo el signo contable se invierte para mostrar deuda positiva. La diferencia no: ya es su efecto.
  const isDebt = PRODUCT_CLASS[account.productKind] === 'liability'
  const natural = (money: Money) => (isDebt ? negate(money) : money)
  const recorded = (money: Money): MeasuredMoney =>
    account.openingKnown
      ? { state: 'known', value: natural(money) }
      : { state: 'unknown', reasons: ['opening_unknown'] }
  return {
    accountId: account.accountId,
    unit: account.unit,
    balance: recorded(account.quantity),
    cost: recorded(account.cost),
    value: value.state === 'unknown' ? value : { ...value, value: natural(value.value) },
    unrealized,
    quote,
  }
}

/**
 * Resumen financiero a partir de una única lectura. Valoriza con las reglas del motor y conserva la cobertura: un dato que
 * falta vuelve estimado el total, y si faltan todos es desconocido, nunca cero.
 */
export const overviewOf = (basis: OverviewBasis): Result<Overview> =>
  attempt(() => {
    const { generatedAt, today, bookUnit, accounts, officialQuotes, month, reviewCount } = basis
    const period = { from: month.from, to: month.to }
    const common = { generatedAt, today, baseUnit: bookUnit, reviewCount }
    // Las reservas y los compromisos no existen todavía: mientras tanto tampoco se conoce el dinero libre.
    const planned = { reserved: NOT_TRACKED, committed: NOT_TRACKED, free: NOT_TRACKED }
    // Sin cuentas no hay nada que medir. Cero diría que no se tiene dinero.
    if (accounts.length === 0) {
      return {
        ...common,
        ...planned,
        liquid: NOT_TRACKED,
        netWorth: NOT_TRACKED,
        assets: NOT_TRACKED,
        liabilities: NOT_TRACKED,
        fxUnrealized: NOT_TRACKED,
        ufUnrealized: NOT_TRACKED,
        quotes: [],
        valuations: [],
        month: {
          ...period,
          income: NOT_TRACKED,
          expense: NOT_TRACKED,
          result: NOT_TRACKED,
          fxRealized: NOT_TRACKED,
          ufRealized: NOT_TRACKED,
          ufRounding: NOT_TRACKED,
        },
      }
    }

    const valued = accounts.map((account) => {
      const { unit, position } = accountStateOf(account)
      // Un saldo conocido en cero vale cero con cualquier cotización: que falte una no lo vuelve desconocido.
      const empty = position !== null && position.quantity === 0n && position.cost === 0n
      const valuation = empty
        ? unwrap(valuate(position, bookUnit, bookUnit, null, today))
        : unwrap(
            valuate(
              position,
              unit,
              bookUnit,
              preferredQuote(officialQuotes, unit, bookUnit) ?? null,
              today,
              officialQuotes,
            ),
          )
      return { account, unit, valuation }
    })
    type Valued = (typeof valued)[number]
    const total = (keep: (item: Valued) => boolean, part: (valuation: Valuation) => MeasuredAggregateMoney) =>
      unwrap(
        sumMeasured(
          valued.filter(keep).map(({ valuation }) => part(valuation)),
          bookUnit,
        ),
      )
    const isUf = (unit: UnitCode) => unit === 'CLF'
    const isLiquid = ({ account }: Valued) => LIQUID.has(account.productKind)
    const quotes = new Map<UnitCode, AppliedQuote>()
    for (const { valuation } of valued) if (valuation.quote) quotes.set(valuation.quote.quote.base, valuation.quote)

    const isDebt = ({ account }: Valued) => PRODUCT_CLASS[account.productKind] === 'liability'
    return {
      ...common,
      ...planned,
      // Las posiciones tienen signo contable: una deuda ya resta.
      netWorth: total(
        () => true,
        ({ value }) => value,
      ),
      assets: total(
        (item) => !isDebt(item),
        ({ value }) => value,
      ),
      liabilities: opposite(total(isDebt, ({ value }) => value)),
      liquid: valued.some(isLiquid) ? total(isLiquid, ({ value }) => value) : NOT_TRACKED,
      fxUnrealized: total(
        ({ unit }) => unit !== bookUnit && !isUf(unit),
        ({ fxUnrealized }) => fxUnrealized,
      ),
      ufUnrealized: total(
        ({ unit }) => unit !== bookUnit && isUf(unit),
        ({ ufUnrealized }) => ufUnrealized,
      ),
      quotes: [...quotes.values()],
      valuations: valued.flatMap(({ account, unit, valuation }) =>
        unit === bookUnit ? [] : [valuationOf(account, valuation)],
      ),
      month: periodResult(month, bookUnit),
    }
  })

/** Implementa `LedgerReader.overview` sobre el adaptador de datos. */
export async function readOverview(source: Pick<OverviewSource, 'overviewBasis'>): Promise<Result<Overview>> {
  const basis = await source.overviewBasis()
  if (!basis.ok) return basis
  const overview = overviewOf(basis.value)
  return overview.ok ? ok(overview.value) : overview
}

/** Implementa `LedgerReader.trend`. Cada mes se mide por separado: un dato desconocido en uno no afecta a los demás. */
export async function readTrend(
  query: TrendQuery,
  source: Pick<OverviewSource, 'trendBasis'>,
): Promise<Result<PeriodResult[]>> {
  const parsed = TrendQuerySchema.safeParse(query)
  if (!parsed.success) return fail('invalid_input')
  const basis = await source.trendBasis(parsed.data)
  if (!basis.ok) return basis
  return attempt(() => basis.value.months.map((month) => periodResult(month, basis.value.bookUnit)))
}
