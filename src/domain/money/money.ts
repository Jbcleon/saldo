import {
  type AggregateMoney,
  AggregateMoneySchema,
  type CalendarDate,
  type FxQuote,
  type Money,
  MoneySchema,
  UNITS,
  type UnitCode,
} from '@/contracts'
import { Fault } from '../fault'
import { allocate, divideRounded } from './rounding'

const RATE_DECIMALS = 12

export const minorOf = (money: Money) => BigInt(money.minor)

/** Construye un importe y falla con `out_of_range` si no cabe en `bigint` de PostgreSQL. */
export function moneyOf(unit: UnitCode, minor: bigint): Money {
  const parsed = MoneySchema.safeParse({ unit, scale: UNITS[unit].scale, minor: minor.toString() })
  if (!parsed.success) throw new Fault('out_of_range', unit)
  return parsed.data
}

export function aggregateOf(unit: UnitCode, minor: bigint): AggregateMoney {
  const parsed = AggregateMoneySchema.safeParse({ unit, scale: UNITS[unit].scale, minor: minor.toString() })
  if (!parsed.success) throw new Fault('out_of_range', 'aggregate')
  return parsed.data
}

export const negate = (money: Money) => moneyOf(money.unit, -minorOf(money))

const power = (exponent: number) => 10n ** BigInt(exponent)

/** Convierte `base` a `quote` con un único redondeo, al final. Nunca invierte una tasa. */
export function convert(amount: Money, fx: FxQuote): Money {
  if (fx.base !== amount.unit) throw new Fault('fx_mismatch', `${amount.unit}/${fx.base}`)
  const [integer = '0', decimals = ''] = fx.rate.split('.')
  const num = minorOf(amount) * BigInt(integer + decimals) * power(UNITS[fx.quote].scale)
  const den = power(decimals.length) * power(amount.scale)
  return moneyOf(fx.quote, divideRounded(num, den))
}

/**
 * Indica si `base` es la cantidad representable más cercana a `paid` con esa cotización y la regla de redondeo vigente.
 * Es una comprobación exacta, sin tolerancia fija: la diferencia admisible resulta de las escalas y de la tasa. No
 * invierte la tasa para registrar nada.
 */
export function isNearest(base: Money, paid: Money, fx: FxQuote): boolean {
  if (fx.base !== base.unit || fx.quote !== paid.unit) throw new Fault('fx_mismatch', `${base.unit}/${paid.unit}`)
  const [integer = '0', decimals = ''] = fx.rate.split('.')
  const num = minorOf(paid) * power(decimals.length) * power(base.scale)
  return divideRounded(num, BigInt(integer + decimals) * power(paid.scale)) === minorOf(base)
}

/**
 * Tasa efectiva de una operación de la que se conocen ambos importes. Falla con `out_of_range` si doce decimales no
 * bastan para reproducir `quote` exactamente.
 */
export function effectiveQuote(base: Money, quote: Money, date: CalendarDate, reference: string | null): FxQuote {
  const [from, to] = [minorOf(base), minorOf(quote)]
  if (from <= 0n || to <= 0n) throw new Fault('out_of_range', 'rate')
  const scaled = divideRounded(to * power(base.scale) * power(RATE_DECIMALS), from * power(quote.scale))
  const digits = scaled.toString().padStart(RATE_DECIMALS + 1, '0')
  const integer = digits.slice(0, -RATE_DECIMALS)
  const decimals = digits.slice(-RATE_DECIMALS).replace(/0+$/, '')
  const fx: FxQuote = {
    base: base.unit,
    quote: quote.unit,
    rate: decimals === '' ? integer : `${integer}.${decimals}`,
    date,
    source: 'operation',
    reference,
  }
  if (scaled === 0n || integer.length > 12 || minorOf(convert(base, fx)) !== to) throw new Fault('out_of_range', 'rate')
  return fx
}

/** Divide un importe en partes que suman exactamente el total. */
export const split = (amount: Money, weights: readonly bigint[]): Money[] =>
  allocate(minorOf(amount), weights).map((minor) => moneyOf(amount.unit, minor))
