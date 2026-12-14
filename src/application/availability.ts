import {
  type Availability,
  DEFAULT_HORIZON,
  fail,
  HORIZONS,
  type Horizon,
  type PlanningBasis,
  type Result,
} from '@/contracts'
import { cardSummary } from '@/domain/credit'
import { dayOf, monthsAfter } from '@/domain/credit/calendar'
import { availabilityOf } from '@/domain/planning'
import { overviewOf } from './overview'

/** Dinero libre dentro de `horizon` meses, a partir de una única lectura. */
export function availabilityFrom(basis: PlanningBasis, horizon: Horizon = DEFAULT_HORIZON): Result<Availability> {
  if (!HORIZONS.includes(horizon)) return fail('invalid_input', 'horizon')
  const overview = overviewOf(basis.overview)
  if (!overview.ok) return overview
  const cards = []
  for (const card of basis.cards) {
    const summary = cardSummary(card)
    if (!summary.ok) return summary
    cards.push(summary.value)
  }
  const { today, bookUnit, accounts, officialQuotes } = basis.overview
  return availabilityOf({
    today,
    until: monthsAfter(today, horizon, dayOf(today)),
    bookUnit,
    liquid: overview.value.liquid,
    accounts,
    officialQuotes,
    cards,
    recurrences: basis.recurrences,
    loans: basis.loans,
    goals: basis.goals,
    movements: basis.movements,
  })
}
