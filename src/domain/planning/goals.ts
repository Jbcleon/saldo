import type { CalendarDate, Goal, GoalProgress, MeasuredAggregateMoney, MeasuredMoney, Result } from '@/contracts'
import { dayOf, monthsAfter } from '../credit/calendar'
import { attempt } from '../fault'
import { sumMeasured } from '../ledger'
import { aggregateOf } from '../money'
import { bookValue, minorIn, reasonsOf, unwrap, type ValuationInput } from './measure'

/** Aportes mensuales desde hoy hasta `targetOn`, contando el de hoy: siempre queda al menos uno. */
function contributionsUntil(today: CalendarDate, targetOn: CalendarDate): bigint {
  let count = 1
  while (monthsAfter(today, count, dayOf(today)) <= targetOn) count++
  return BigInt(count)
}

/** Cuánto lleva una meta y cuánto le falta. Solo calcula: no mueve ni reserva dinero. */
export const goalProgress = (
  { id: goalId, name, target, targetOn, covers, status, closedOn, reserves }: Goal,
  input: ValuationInput,
): Result<GoalProgress> =>
  attempt(() => {
    const { today, bookUnit } = input
    const shared = target !== null && reserves.every(({ amount }) => amount.unit === target.unit)
    const unit = shared ? target.unit : bookUnit
    const inUnit = (value: MeasuredMoney) => (shared ? value : bookValue(value, today, input))
    const reserved = unwrap(
      sumMeasured(
        reserves.map(({ amount }) => inUnit({ state: 'known', value: amount })),
        unit,
      ),
    )
    const base = { goalId, name, target, targetOn, covers, status, closedOn, reserved }
    if (target === null || status !== 'active') return { ...base, remaining: null, monthly: null }

    const wanted = inUnit({ state: 'known', value: target })
    const reasons = [...new Set([...reasonsOf(wanted), ...reasonsOf(reserved)])]
    const measured = (minor: bigint): MeasuredAggregateMoney => {
      // Sin uno de los dos importes, la diferencia no significa nada.
      if (wanted.state === 'unknown' || reserved.state === 'unknown') return { state: 'unknown', reasons }
      const value = aggregateOf(unit, minor)
      return reasons.length === 0 ? { state: 'known', value } : { state: 'estimated', value, reasons }
    }
    const missing = minorIn(wanted) - minorIn(reserved)
    const left = missing > 0n ? missing : 0n
    if (targetOn === null || targetOn < today) return { ...base, remaining: measured(left), monthly: null }
    const count = contributionsUntil(today, targetOn)
    return { ...base, remaining: measured(left), monthly: measured((left + count - 1n) / count) }
  })
