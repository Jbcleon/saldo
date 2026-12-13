import type { CalendarDate, OccurrenceResolution, Recurrence, RecurrenceTerms } from '@/contracts'
import { addDays, monthsAfter, nextOnDay } from '../credit/calendar'

export type Occurrence = {
  readonly recurrenceId: Recurrence['id']
  /** Fecha prevista. La identifica dentro de su recurrencia. */
  readonly expectedOn: CalendarDate
  readonly terms: RecurrenceTerms
  /** `null` si sigue pendiente. */
  readonly resolution: Exclude<OccurrenceResolution, { state: 'pending' }> | null
}

/** Fecha número `index` de unas condiciones. Se calcula siempre desde la primera: así un mes corto no corre las demás. */
function dateAt({ startsOn, frequency }: RecurrenceTerms, index: number): CalendarDate {
  if (frequency.period === 'week') return addDays(startsOn, 7 * frequency.every * index)
  const first = nextOnDay(addDays(startsOn, -1), frequency.day)
  return monthsAfter(first, frequency.every * index, frequency.day)
}

/**
 * Ocurrencias desde el inicio de la recurrencia hasta `until`, inclusive. Cada versión rige hasta el día anterior al inicio de
 * la siguiente, así que un cambio de condiciones no mueve ni repite lo anterior.
 */
export function occurrencesOf({ id, versions, endsOn, resolved }: Recurrence, until: CalendarDate): Occurrence[] {
  const resolutions = new Map(resolved.map(({ expectedOn, resolution }) => [expectedOn, resolution]))
  const limit = endsOn !== null && endsOn < until ? endsOn : until
  return versions.flatMap((terms, i) => {
    const next = versions[i + 1]
    const occurrences: Occurrence[] = []
    for (let index = 0; ; index++) {
      const expectedOn = dateAt(terms, index)
      if (expectedOn > limit || (next !== undefined && expectedOn >= next.startsOn)) return occurrences
      occurrences.push({ recurrenceId: id, expectedOn, terms, resolution: resolutions.get(expectedOn) ?? null })
    }
  })
}
