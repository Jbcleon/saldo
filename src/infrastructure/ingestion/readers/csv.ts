import type { Cell, DocumentReader } from '@/application/ingestion/adapters'
import { ok } from '@/contracts'
import { LIMITS, textCell } from './limits'
import { decodeText } from './text'
import { unreadable } from './unreadable'

/** El que aparece en más líneas del comienzo. En un empate gana el punto y coma: la coma también separa decimales. */
function delimiterOf(text: string): string | null {
  const lines = text
    .replace(/"[^"]*"/g, '')
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim() !== '')
    .slice(0, 30)
  const [best] = [';', '\t', ',']
    .map((delimiter) => ({ delimiter, lines: lines.filter((line) => line.includes(delimiter)).length }))
    .sort((a, b) => b.lines - a.lines)
  return best === undefined || best.lines === 0 ? null : best.delimiter
}

/** RFC 4180, con cualquier separador. `null` si una comilla queda abierta o se pasa de los límites. */
function rowsOf(text: string, delimiter: string): Cell[][] | null {
  const rows: Cell[][] = []
  let row: Cell[] = []
  let field = ''
  let quoted = false
  const endField = () => {
    row.push(textCell(field))
    field = ''
  }
  const endRow = () => {
    endField()
    rows.push(row)
    row = []
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string
    if (quoted) {
      if (char !== '"') field += char
      else if (text[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = false
    } else if (char === '"' && field.trim() === '') {
      field = ''
      quoted = true
    } else if (char === delimiter) endField()
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++
      endRow()
    } else field += char
    if (rows.length > LIMITS.rows || row.length > LIMITS.columns) return null
  }
  if (quoted) return null
  if (field !== '' || row.length > 0) endRow()
  return rows
}

/** Va al final de la lista de lectores: cualquier texto con separadores le sirve. */
export const csvReader: DocumentReader = {
  format: 'csv',
  matches: (bytes) => {
    const text = decodeText(bytes)
    return text !== null && delimiterOf(text) !== null
  },
  read: async (bytes) => {
    const text = decodeText(bytes)
    const delimiter = text === null ? null : delimiterOf(text)
    if (text === null || delimiter === null) return unreadable('csv', 'damaged')
    const rows = rowsOf(text, delimiter)
    return rows === null ? unreadable('csv', 'limits') : ok({ kind: 'table', sheets: [{ name: 'CSV', rows }] })
  },
}
