import { read, SSF, type WorkBook, type WorkSheet } from '@e965/xlsx'
import type { Cell, Sheet } from '@/application/ingestion/adapters'
import { LIMITS, type Reason, textCell } from '../limits.ts'
import { extract, pack } from './zip.ts'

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

export function readWorkbook(bytes: Uint8Array): { kind: 'table'; sheets: Sheet[] } | Reason {
  let book: WorkBook
  try {
    book = read(bytes, {
      ...{ type: 'array', dense: true, sheetRows: LIMITS.rows + 1, cellNF: true },
      // Solo valores: ni fórmulas, ni macros, ni HTML, ni vínculos.
      ...{ cellFormula: false, cellHTML: false, cellText: false, cellStyles: false, bookVBA: false, bookDeps: false },
    })
  } catch (error) {
    return /password|encrypt/i.test(String(error)) ? 'protected' : 'damaged'
  }
  if (book.SheetNames.length > LIMITS.sheets) return 'limits'
  const date1904 = book.Workbook?.WBProps?.date1904 === true
  const sheets: Sheet[] = []
  let cells = 0
  for (const name of book.SheetNames) {
    const sheet = sheetOf(name, book.Sheets[name], date1904)
    if (sheet === null) return 'limits'
    cells += sheet.rows.reduce((sum, row) => sum + row.length, 0)
    if (cells > LIMITS.cells) return 'limits'
    sheets.push(sheet)
  }
  return { kind: 'table', sheets }
}

const TYPES = '[Content_Types].xml'
const PART = /^(_rels|xl)\/.+\.(xml|rels)$/i

/**
 * Un XLSX es un ZIP, y la biblioteca lo interpreta a su manera: acepta índices contradictorios, otros formatos y archivos
 * dentro de archivos. Por eso nunca recibe el original, sino uno armado aquí solo con las partes de un libro de Excel.
 */
export function readXlsx(bytes: Uint8Array) {
  const entries = extract(bytes, (name) => name === TYPES || PART.test(name), LIMITS.inflated)
  if (entries === null) return 'limits'
  const names = new Set(entries.map(({ name }) => name))
  return names.has(TYPES) && names.has('xl/workbook.xml') ? readWorkbook(pack(entries)) : 'damaged'
}
