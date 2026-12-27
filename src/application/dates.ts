import { type CalendarDate, fail, type Result } from '@/contracts'

export type Clock = () => Date

const SANTIAGO = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Santiago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** Fecha civil de un instante en America/Santiago. */
export function civilDate(instant: Date): CalendarDate {
  const part = Object.fromEntries(SANTIAGO.formatToParts(instant).map(({ type, value }) => [type, value]))
  return `${part.year}-${part.month}-${part.day}`
}

/** Un hecho futuro es una proyección y no genera asientos. `null` si todas las fechas ya llegaron. */
export const rejectFuture = (dates: readonly CalendarDate[], now: Clock): Result<never> | null =>
  dates.some((date) => date > civilDate(now())) ? fail('invalid_input', 'future_date') : null

const SANTIAGO_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Santiago',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

/** Compara una hora local de un aviso bancario con el instante registrado de apertura. */
export function noticeAfterOpening(on: CalendarDate, time: string, recordedAt: string): boolean {
  const opening = new Date(recordedAt)
  if (!Number.isFinite(opening.getTime()) || civilDate(opening) !== on) return false
  const openingTime = SANTIAGO_CLOCK.format(opening)
  return time > openingTime.slice(0, time.length)
}
