import type { CalendarDate, OccurrenceView, Recurrence, UnlinkedMovement } from '@/contracts'
import { dayOf, monthsAfter } from '../credit/calendar'
import { occurrenceCandidates } from './candidates'
import { amountOf, dateOf, isPending, type Occurrence, occurrencesDue } from './occurrences'

/** Lo ya resuelto se muestra un mes; lo que falta resolver, siempre. */
const RESOLVED_MONTHS = 1

function stateOf({ resolution }: Occurrence, date: CalendarDate, today: CalendarDate): OccurrenceView['state'] {
  if (resolution?.state === 'settled') return 'paid'
  if (resolution?.state === 'skipped') return 'skipped'
  if (date < today) return 'review'
  return resolution === null ? 'expected' : 'confirmed'
}

/** Ocurrencias hasta `until` con su situación, por fecha. */
export function occurrenceViews(
  recurrences: readonly Recurrence[],
  movements: readonly UnlinkedMovement[],
  today: CalendarDate,
  until: CalendarDate,
): OccurrenceView[] {
  const since = monthsAfter(today, -RESOLVED_MONTHS, dayOf(today))
  return recurrences
    .flatMap((recurrence) => occurrencesDue(recurrence, until))
    .filter((occurrence) => isPending(occurrence) || dateOf(occurrence) >= since)
    .map((occurrence) => {
      const { recurrenceId, expectedOn, resolution } = occurrence
      const { kind, description, accountId, categoryId } = occurrence.terms
      const date = dateOf(occurrence)
      return {
        ...{ recurrenceId, expectedOn, kind, description, accountId, categoryId },
        state: stateOf(occurrence, date, today),
        date,
        amount: amountOf(occurrence),
        entryId: resolution?.state === 'settled' ? resolution.entryId : null,
        note: resolution?.state === 'skipped' ? resolution.note : null,
        candidates: occurrenceCandidates(occurrence, movements),
      }
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}
