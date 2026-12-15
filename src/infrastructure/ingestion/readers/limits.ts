import type { Cell } from '@/application/ingestion/adapters'

/** Un estado de cuenta real queda muy por debajo. Pasarlos es un archivo dañado o hecho para agotar recursos. */
export const LIMITS = {
  ...{ rows: 10_000, columns: 64, sheets: 20, cells: 200_000, pages: 60, fragments: 40_000, text: 1_000 },
  inflated: 30 * 1024 * 1024,
}

/** Un código fijo: el mensaje de una biblioteca puede repetir contenido del archivo. */
export type Reason = 'limits' | 'damaged' | 'protected' | 'no_text'

export const textCell = (text: string): Cell => {
  const value = text.trim().slice(0, LIMITS.text)
  return value === '' ? null : { kind: 'text', value }
}
