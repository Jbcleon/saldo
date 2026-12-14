import type { CalendarDate, MeasuredMoney, OccurrenceResolution, Recurrence, RecurrenceTerms } from '@/contracts'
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

/** Cuándo se espera: la fecha que confirmó la persona o la prevista. */
export const dateOf = ({ expectedOn, resolution }: Occurrence): CalendarDate =>
  resolution?.state === 'confirmed' ? resolution.date : expectedOn

/** Todavía falta el pago, se haya confirmado o no. */
export const isPending = ({ resolution }: Occurrence) => resolution === null || resolution.state === 'confirmed'

export function amountOf({ terms: { expected }, resolution }: Occurrence): MeasuredMoney {
  if (resolution?.state === 'confirmed') return { state: 'known', value: resolution.amount }
  if (expected.kind === 'fixed') return { state: 'known', value: expected.amount }
  return expected.estimate === null
    ? { state: 'unknown', reasons: ['projected'] }
    : { state: 'estimated', value: expected.estimate, reasons: ['projected'] }
}

/** Ocurrencias cuya fecha efectiva cae hasta `until`, también las previstas para después y confirmadas para antes. */
export function occurrencesDue(recurrence: Recurrence, until: CalendarDate): Occurrence[] {
  const last = recurrence.resolved.reduce(
    (latest, { expectedOn, resolution }) =>
      resolution.state === 'confirmed' && expectedOn > latest ? expectedOn : latest,
    until,
  )
  return occurrencesOf(recurrence, last).filter((occurrence) => dateOf(occurrence) <= until)
}
