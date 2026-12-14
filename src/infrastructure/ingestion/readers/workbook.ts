import { read, SSF, type WorkBook, type WorkSheet } from '@e965/xlsx'
import type { Cell, DocumentReader, Sheet } from '@/application/ingestion/adapters'
import { type DocumentFormat, ok, type Result } from '@/contracts'
import { LIMITS, textCell, unreadable } from './limits'
import { startsWith } from './text'
import { inspectZip } from './zip'

const CFB = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const ZIP = [0x50, 0x4b, 0x03, 0x04]

type RawCell = { t: string; v?: unknown; z?: string | number }

const pad = (value: number, length = 2) => value.toString().padStart(length, '0')

/** Excel guarda quince cifras significativas: las demás son ruido de la representación binaria. */
const decimal = (value: number) => String(Number(value.toPrecision(15)))

function cellOf(cell: RawCell | undefined, date1904: boolean): Cell {
  if (cell === undefined || cell.v === undefined) return null
  if (cell.t === 's') return textCell(String(cell.v))
  // Un error de fórmula o un valor lógico no es un dato de un movimiento.
  if (cell.t !== 'n' || typeof cell.v !== 'number' || !Number.isFinite(cell.v)) return null
  if (cell.z !== undefined && SSF.is_date(String(cell.z))) {
    const date = SSF.parse_date_code(cell.v, { date1904 })
    if (date && date.y > 0) return { kind: 'date', value: `${pad(date.y, 4)}-${pad(date.m)}-${pad(date.d)}` }
  }
  return { kind: 'number', value: decimal(cell.v) }
}

function sheetOf(name: string, sheet: WorkSheet | undefined, date1904: boolean): Sheet | null {
  const data = (sheet as { '!data'?: (RawCell | undefined)[][] } | undefined)?.['!data'] ?? []
  if (data.length > LIMITS.rows || data.some((row) => row !== undefined && row.length > LIMITS.columns)) return null
  // Las filas y celdas vacías faltan en el arreglo: se recorre por posición para conservar su número.
  const rows = Array.from({ length: data.length }, (_, r) =>
    Array.from({ length: data[r]?.length ?? 0 }, (_, c) => cellOf(data[r]?.[c], date1904)),
  )
  return { name: name.slice(0, 40), rows }
}

function readWorkbook(bytes: Uint8Array, format: DocumentFormat): Result<{ kind: 'table'; sheets: Sheet[] }> {
  let book: WorkBook
  try {
    book = read(bytes, {
      ...{ type: 'array', dense: true, sheetRows: LIMITS.rows + 1, cellNF: true },
      // Solo valores: ni fórmulas, ni macros, ni HTML, ni vínculos.
      ...{ cellFormula: false, cellHTML: false, cellText: false, cellStyles: false, bookVBA: false, bookDeps: false },
    })
  } catch (error) {
    return unreadable(format, /password|encrypt/i.test(String(error)) ? 'protected' : 'damaged')
  }
  if (book.SheetNames.length > LIMITS.sheets) return unreadable(format, 'limits')
  const date1904 = book.Workbook?.WBProps?.date1904 === true
  const sheets: Sheet[] = []
  for (const name of book.SheetNames) {
    const sheet = sheetOf(name, book.Sheets[name], date1904)
    if (sheet === null) return unreadable(format, 'limits')
    sheets.push(sheet)
  }
  return ok({ kind: 'table', sheets })
}

export const xlsReader: DocumentReader = {
  format: 'xls',
  matches: (bytes) => startsWith(bytes, CFB),
  read: async (bytes) => readWorkbook(bytes, 'xls'),
}

export const xlsxReader: DocumentReader = {
  format: 'xlsx',
  matches: (bytes) => startsWith(bytes, ZIP),
  read: async (bytes) => {
    const names = inspectZip(bytes, LIMITS.inflated)
    if (names === null) return unreadable('xlsx', 'limits')
    return names.includes('xl/workbook.xml') ? readWorkbook(bytes, 'xlsx') : unreadable('xlsx', 'damaged')
  },
}
