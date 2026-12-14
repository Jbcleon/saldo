import type { Cell } from '@/application/ingestion/adapters'
import { type DocumentFormat, fail, type Result } from '@/contracts'

/** Un estado de cuenta real queda muy por debajo. Pasarlos es un archivo dañado o hecho para agotar recursos. */
export const LIMITS = { rows: 10_000, columns: 64, sheets: 20, pages: 60, text: 1_000, inflated: 60 * 1024 * 1024 }

/** El detalle es un código fijo: el mensaje de una biblioteca puede repetir contenido del archivo. */
export const unreadable = (format: DocumentFormat, reason: 'limits' | 'damaged' | 'protected' | 'no_text') =>
  fail('document_unreadable', `${format}:${reason}`) as Result<never>

export const textCell = (text: string): Cell => {
  const value = text.trim().slice(0, LIMITS.text)
  return value === '' ? null : { kind: 'text', value }
}
