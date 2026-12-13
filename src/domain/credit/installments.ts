import type { CalendarDate, CardSummary, CardTerms, Installment, Money, PlannedPurchase } from '@/contracts'
import { Fault } from '../fault'
import { minorOf, split } from '../money/money'
import { addDays, dayOf, monthsAfter, nextOnDay } from './calendar'

export type ScheduledInstallment = Installment & { readonly closingOn: CalendarDate }

/**
 * Cierre que incluiría una compra: el primero desde su contabilización. Si es posterior al último estado de cuenta, no puede
 * ser uno anterior al próximo. `null` si no se conoce el día de cierre.
 */
export function firstClosing(
  postedOn: CalendarDate,
  { terms, statement, nextClosingOn }: Pick<CardSummary, 'terms' | 'statement' | 'nextClosingOn'>,
): CalendarDate | null {
  const closingDay = terms?.closingDay ?? null
  if (closingDay === null) return null
  const usual = nextOnDay(addDays(postedOn, -1), closingDay)
  const pending = statement !== null && nextClosingOn !== null && postedOn > statement.closingOn
  return pending && usual < nextClosingOn ? nextClosingOn : usual
}

/**
 * Cuotas sin interés: suman exactamente la compra, con la regla de redondeo aprobada, y se cobran una por cierre. Si el
 * primer cierre es el último día de un mes corto, los siguientes vuelven al día de cierre de la tarjeta.
 */
export function installmentsOf(
  purchase: Pick<PlannedPurchase, 'entryId' | 'description' | 'amount' | 'count' | 'firstClosingOn'>,
  terms: Pick<CardTerms, 'closingDay'> | null,
): ScheduledInstallment[] {
  const { entryId, description, amount, count, firstClosingOn } = purchase
  if (minorOf(amount) <= 0n || count < 1) throw new Fault('invalid_input', 'installments')
  const closingDay = terms?.closingDay ?? null
  const day =
    closingDay !== null && monthsAfter(firstClosingOn, 0, closingDay) === firstClosingOn
      ? closingDay
      : dayOf(firstClosingOn)
  return split(amount, Array<bigint>(count).fill(1n)).map((part: Money, index) => ({
    entryId,
    description,
    number: index + 1,
    count,
    amount: part,
    closingOn: monthsAfter(firstClosingOn, index, day),
  }))
}
