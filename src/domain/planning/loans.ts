import type {
  CalendarDate,
  LoanInstallment,
  LoanSchedule,
  LoanSummary,
  MeasuredMoney,
  Result,
  UnlinkedMovement,
} from '@/contracts'
import { attempt } from '../fault'
import { sumMeasured } from '../ledger'
import { minorOf, moneyOf } from '../money'
import { installmentCandidates } from './candidates'
import { unwrap } from './measure'

export const pendingInstallments = ({ installments, settled }: LoanSchedule): LoanInstallment[] =>
  installments.filter(({ number }) => !settled.some((paid) => paid.number === number))

/** Resume un calendario. No calcula intereses: solo suma los que informó el acreedor. */
export const loanSummary = (
  schedule: LoanSchedule,
  today: CalendarDate,
  movements: readonly UnlinkedMovement[],
): Result<LoanSummary> =>
  attempt(() => {
    const { accountId, asOf, installments, settled } = schedule
    const pending = pendingInstallments(schedule)
    // Todas las cuotas de un calendario comparten unidad y hay al menos una.
    const unit = (installments[0] as LoanInstallment).total.unit
    const costOf = ({ total, breakdown }: LoanInstallment): MeasuredMoney =>
      breakdown === null
        ? { state: 'unknown', reasons: ['not_tracked'] }
        : { state: 'known', value: moneyOf(unit, minorOf(total) - minorOf(breakdown.principal)) }
    return {
      accountId,
      asOf,
      next: pending.find(({ dueOn }) => dueOn >= today) ?? null,
      unconfirmed: pending.filter(({ dueOn }) => dueOn < today),
      pending: pending.length,
      settled: settled.length,
      remaining: unwrap(
        sumMeasured(
          pending.map(({ total }) => ({ state: 'known', value: total })),
          unit,
        ),
      ),
      cost: unwrap(sumMeasured(pending.map(costOf), unit)),
      candidates: pending
        .map((item) => ({ number: item.number, movements: installmentCandidates(schedule, item, movements) }))
        .filter((item) => item.movements.length > 0),
    }
  })
