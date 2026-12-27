import type { Cell } from '@/application/ingestion/adapters'
import { type CalendarDate, CalendarDateSchema, type Money, MoneySchema, UNITS, type UnitCode } from '@/contracts'

/*
 * Cómo leer importes y fechas escritos por otros. Ante la duda devuelven `null` y el adaptador informa un aviso: ninguna
 * función de aquí completa ni corrige un valor.
 */

/** `any` acepta las dos y descarta lo que se puede leer de dos maneras distintas. */
export type Notation = 'es' | 'en' | 'any'

/** Con separador de miles bien puesto o sin él. `1.23` en español no es un importe: los grupos son de tres. */
const NUMBER = {
  es: /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?$/,
  en: /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/,
}

/** El número en la unidad menor, o `null` si no está en esa notación o tiene decimales que no caben. Nada se redondea. */
function readNumber(text: string, unit: UnitCode, notation: 'es' | 'en'): bigint | null {
  const [, integer, decimals = ''] = text.match(NUMBER[notation]) ?? []
  const { scale } = UNITS[unit]
  if (integer === undefined || /[1-9]/.test(decimals.slice(scale))) return null
  return BigInt(integer.replace(/[.,]/g, '') + decimals.slice(0, scale).padEnd(scale, '0'))
}

/** Importe con signo en la unidad menor. Una celda numérica ya es exacta; un texto se lee según su notación. */
export function parseAmount(cell: Cell | string, unit: UnitCode, notation: Notation = 'es'): bigint | null {
  if (cell === null) return null
  const { kind, value } = typeof cell === 'string' ? { kind: 'text' as const, value: cell } : cell
  if (kind === 'date') return null
  // El signo puede ir antes o después del símbolo, pero no en los dos lugares.
  const [, before = '', after = '', text = ''] =
    value.trim().match(/^([-−+]?)\s*(?:(?:US\$|USD|CLP|\$)\s*([-−+]?)\s*)?(.*)$/i) ?? []
  if (before !== '' && after !== '') return null
  const tried = (kind === 'number' ? ['en'] : notation === 'any' ? ['es', 'en'] : [notation]) as ('es' | 'en')[]
  const readings = new Set(tried.map((as) => readNumber(text, unit, as)).filter((minor) => minor !== null))
  const [minor] = readings
  if (minor === undefined || readings.size > 1) return null
  return /[-−]/.test(before + after) ? -minor : minor
}

/** Un importe o `null` si no cabe en el contrato. */
export function toMoney(unit: UnitCode, minor: bigint): Money | null {
  const parsed = MoneySchema.safeParse({ unit, scale: UNITS[unit].scale, minor: minor.toString() })
  return parsed.success ? parsed.data : null
}

const civil = (year: number, month: number, day: number): CalendarDate | null => {
  const text = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const parsed = CalendarDateSchema.safeParse(text)
  return parsed.success ? parsed.data : null
}

/** `dd/mm/aaaa`, `dd-mm-aa` o una celda de fecha. El orden es siempre el chileno. */
export function parseDate(cell: Cell | string): CalendarDate | null {
  if (cell === null) return null
  const { kind, value } = typeof cell === 'string' ? { kind: 'text' as const, value: cell } : cell
  if (kind === 'date') return CalendarDateSchema.safeParse(value).data ?? null
  const [, day, month, year] = value.trim().match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})$/) ?? []
  if (year === undefined) return null
  return civil(Number(year.length === 2 ? `20${year}` : year), Number(month), Number(day))
}

/**
 * Una fecha sin año, `dd/mm`, es la más reciente que no pasa de `until`, que es cuando se emitió el documento. Así un cierre
 * de enero deja diciembre en el año anterior.
 */
export function parseDayMonth(cell: Cell | string, until: CalendarDate): CalendarDate | null {
  const text = typeof cell === 'string' ? cell : cell?.kind === 'text' ? cell.value : ''
  const [, day, month] = text.trim().match(/^(\d{1,2})[/-](\d{1,2})$/) ?? []
  if (month === undefined) return null
  const year = Number(until.slice(0, 4))
  const same = civil(year, Number(month), Number(day))
  return same !== null && same <= until ? same : civil(year - 1, Number(month), Number(day))
}

const MONTHS = 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split(' ')

/** La primera fecha escrita como `10 de marzo de 2026`. */
export function parseLongDate(text: string): CalendarDate | null {
  const [, day, month = '', year] = text.toLowerCase().match(/\b(\d{1,2}) de ([a-z]{4,10}) de (\d{4})\b/) ?? []
  const index = MONTHS.indexOf(month)
  return index === -1 ? null : civil(Number(year), index + 1, Number(day))
}

/** Hora civil explícita junto a la fecha del movimiento. La hora de recepción del correo nunca la sustituye. */
export function parseNoticeTime(text: string, on: CalendarDate): string | null {
  const hours = new Set<string>()
  for (const [, date, time] of text.matchAll(
    /\b(\d{2}[/-]\d{2}[/-]\d{4}|\d{1,2} de [a-z]{4,10} de \d{4})(?:[ ,]+(?:a las )?|\n[ \t]*)([01]\d:[0-5]\d(?::[0-5]\d)?|2[0-3]:[0-5]\d(?::[0-5]\d)?)(?![:\d])(?!(?:[ \t]*(?:a\.?m\.?|p\.?m\.?)))/gi,
  )) {
    if (date && time && (parseDate(date) ?? parseLongDate(date)) === on) hours.add(time)
  }
  return hours.size === 1 ? (hours.values().next().value ?? null) : null
}
