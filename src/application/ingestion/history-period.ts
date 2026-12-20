import { CalendarDateSchema, type Instant } from '@/contracts'
import { civilDate } from '../dates'

/** Primera hora efectiva del día en Santiago, incluso cuando el cambio DST omite medianoche. */
export function startOfSantiagoDay(value: string): Instant {
  const day = CalendarDateSchema.parse(value)
  const center = Date.parse(`${day}T12:00:00Z`)
  let low = center - 36 * 3600000,
    high = center + 36 * 3600000
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (civilDate(new Date(middle)) < day) low = middle + 1
    else high = middle
  }
  if (civilDate(new Date(low)) !== day) throw new Error('Fecha no disponible')
  return new Date(low).toISOString()
}

/** Selector inclusivo de fechas civiles; el límite de Graph es exclusivo y nunca se envía al futuro. */
export function mailHistoryPeriod(from: string, through: string, now = new Date()): { from: Instant; to: Instant } {
  const first = CalendarDateSchema.parse(from),
    last = CalendarDateSchema.parse(through)
  if (first < '1990-01-01' || first > last || last > civilDate(now)) throw new Error('Periodo inválido')
  const following = new Date(`${last}T12:00:00Z`)
  following.setUTCDate(following.getUTCDate() + 1)
  const start = startOfSantiagoDay(first),
    end = startOfSantiagoDay(following.toISOString().slice(0, 10))
  const to = new Date(Math.min(Date.parse(end), now.getTime())).toISOString()
  if (start >= to) throw new Error('Periodo vacío')
  return { from: start, to }
}
