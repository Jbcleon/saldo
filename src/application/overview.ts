import {
  type AppliedQuote,
  type MeasuredAggregateMoney,
  type Overview,
  type OverviewBasis,
  ok,
  PRODUCT_CLASS,
  type ProductKind,
  type Result,
  SYSTEM_ACCOUNT_ROLES,
  type SystemAccountRole,
  type UnitCode,
} from '@/contracts'
import { attempt, Fault } from '@/domain/fault'
import { accountStateOf, resultOf, sumMeasured, type Valuation, valuate } from '@/domain/ledger'
import { aggregateOf } from '@/domain/money'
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

    const system = Object.fromEntries(
      SYSTEM_ACCOUNT_ROLES.map((role) => {
        const sum = month.system[role]
        if (sum.unit !== bookUnit) throw new Fault('unit_mismatch', role)
        return [role, BigInt(sum.minor)]
      }),
    ) as Record<SystemAccountRole, bigint>
    const { unmeasuredFx, unmeasuredUf } = month
    const results = unwrap(resultOf({ accounts: new Map(), system, unmeasuredFx, unmeasuredUf }, bookUnit))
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
      month: {
        ...period,
        ...results,
        result: unwrap(sumMeasured([results.income, opposite(results.expense)], bookUnit)),
      },
    }
  })

/** Implementa `LedgerReader.overview` sobre el adaptador de datos. */
export async function readOverview(source: OverviewSource): Promise<Result<Overview>> {
  const basis = await source.overviewBasis()
  if (!basis.ok) return basis
  const overview = overviewOf(basis.value)
  return overview.ok ? ok(overview.value) : overview
}
