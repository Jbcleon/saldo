import type { CalendarDate } from '@/contracts'

// Fechas civiles. Se usa UTC solo para contar días: ninguna depende de una hora ni de una zona.
const utc = (date: CalendarDate) => new Date(`${date}T00:00:00Z`)
const civil = (date: Date): CalendarDate => date.toISOString().slice(0, 10)

export const dayOf = (date: CalendarDate) => Number(date.slice(8))

export function addDays(date: CalendarDate, days: number): CalendarDate {
  const result = utc(date)
  result.setUTCDate(result.getUTCDate() + days)
  return civil(result)
}

/** El día `day` del mes que está `months` después del de `date`; si no existe, el último de ese mes. */
export function monthsAfter(date: CalendarDate, months: number, day: number): CalendarDate {
  const [year = 0, month = 1] = date.split('-').map(Number)
  const last = new Date(Date.UTC(year, month + months, 0))
  return civil(new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(day, last.getUTCDate()))))
}

/** La primera fecha posterior a `date` que cae en el día `day`, con el mismo ajuste de fin de mes. */
export function nextOnDay(date: CalendarDate, day: number): CalendarDate {
  const same = monthsAfter(date, 0, day)
  return same > date ? same : monthsAfter(date, 1, day)
}
