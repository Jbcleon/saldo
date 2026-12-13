import type {
  CalendarDate,
  FxQuote,
  GapReason,
  MeasuredAggregateMoney,
  MeasuredMoney,
  Result,
  UnitCode,
} from '@/contracts'
import { Fault } from '../fault'
import { valuate } from '../ledger'
import { minorOf } from '../money'
import { preferredQuote } from '../money/quotes'

export type ValuationInput = {
  readonly today: CalendarDate
  readonly bookUnit: UnitCode
  readonly officialQuotes: readonly FxQuote[]
}

export const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Fault(result.error.code, result.error.detail)
  return result.value
}

export const reasonsOf = (measured: MeasuredAggregateMoney): GapReason[] =>
  measured.state === 'known' ? [] : measured.reasons
/** Importe con que participa en una suma. Uno desconocido no aporta, y sus motivos deben conservarse aparte. */
export const minorIn = (measured: MeasuredAggregateMoney) =>
  measured.state === 'unknown' ? 0n : BigInt(measured.value.minor)

/**
 * Valor en la unidad de contabilización a la tasa de hoy. Lo que ocurre después de hoy puede valer otra cosa cuando llegue,
 * así que queda estimado.
 */
export function bookValue(
  amount: MeasuredMoney,
  on: CalendarDate,
  { today, bookUnit, officialQuotes }: ValuationInput,
): MeasuredMoney {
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
