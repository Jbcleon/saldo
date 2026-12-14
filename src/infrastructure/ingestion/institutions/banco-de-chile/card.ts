import type { Cell, SourceAdapter, SourceDocument } from '@/application/ingestion/adapters'
import {
  type CalendarDate,
  fail,
  type ImportNotice,
  ok,
  type ParsedSource,
  type Result,
  type SourceMovement,
  type SourceProfile,
  type SourceSection,
  type UnitCode,
} from '@/contracts'
import { foldText } from '@/domain/ingestion/text'
import { isCardStatement, parseCardStatement } from '../../formats/card-statement'
import {
  type Columns,
  findColumns,
  lastDigits,
  mentions,
  movementOf,
  type Row,
  rowsOf,
  statementOf,
  textOf,
  unreadableRow,
  valuesAfter,
} from '../../rows'
import { parseAmount, parseDate, parseDayMonth, toMoney } from '../../values'
import { BANK } from './wording'

/*
 * Movimientos facturados de una tarjeta. Estructura descrita por https://github.com/JoZeuZz/wealthfolio-chile
 * (docs/BANK_FORMATS.md); aquí no se comprobó con un documento del banco. Esa descripción no muestra pagos, devoluciones ni
 * cuotas: un importe negativo se toma como abono sin suponer cuál, y de una cuota no se conoce el total de la compra.
 */

const COMMON = { category: /^categoria$/, date: /^fecha$/, description: /^descripcion$/ }
const BLOCKS = [
  {
    title: /^movimientos nacionales/,
    unit: 'CLP',
    headings: { ...COMMON, quota: /^cuotas$/, amount: /^monto \(\$\)$/ },
  },
  {
    ...{ title: /^movimientos internacionales/, unit: 'USD' },
    headings: { ...COMMON, quota: /^pais$/, amount: /^monto \(usd\)$/ },
  },
] as const satisfies readonly { title: RegExp; unit: UnitCode; headings: Record<string, RegExp> }[]
type Block = (typeof BLOCKS)[number]

/** Los pesos siguen la notación chilena. Los dólares llegan con punto o con coma, según cómo se guardó la planilla. */
const amountIn = (cell: Cell, unit: UnitCode) => parseAmount(cell, unit, unit === 'CLP' ? 'es' : 'any')

const QUOTA = /^(\d{1,2})\/(\d{1,2})$/

/** `undefined` si el texto de las cuotas no se entiende. */
function installmentOf(text: string) {
  if (text === '') return null
  const [, number, count] = text.replace(/\s+/g, '').match(QUOTA) ?? []
  if (count === undefined) return undefined
  return Number(count) < 2 ? null : { part: 'one' as const, number: Number(number), count: Number(count), total: null }
}

function readMovement(
  { cells, locator }: Row,
  at: Columns<keyof Block['headings']>,
  { unit }: Block,
  until: CalendarDate | null,
): SourceMovement | null | 'text' {
  const dated = cells[at.date] ?? null
  const amount = amountIn(cells[at.amount] ?? null, unit)
  const occurredOn = parseDate(dated) ?? (until === null ? null : parseDayMonth(dated, until))
  if (amount === null && occurredOn === null && (cells[at.amount] ?? null) === null) return 'text'
  const installment = unit === 'CLP' ? installmentOf(textOf(cells[at.quota])) : null
  if (amount === null || occurredOn === null || installment === undefined) return null
  const description = textOf(cells[at.description])
  const payment = /\b(pago|abono en cuenta)\b/.test(foldText(description))
  return movementOf({
    // En esta planilla un cargo es positivo y aumenta la deuda.
    ...{ unit, minor: -amount, occurredOn, description, locator, installment },
    nature: amount > 0n ? 'purchase' : payment ? 'card_payment' : 'other',
  })
}

/** Las filas de un bloque, desde su título hasta el siguiente. Lo anterior al primer título es del primer bloque. */
function blocksOf(rows: readonly Row[]): { block: Block; rows: Row[] }[] {
  const found: { block: Block; rows: Row[] }[] = []
  const before: Row[] = []
  for (const row of rows) {
    const block = BLOCKS.find(({ title }) => row.cells.some((cell) => title.test(foldText(textOf(cell)))))
    if (block !== undefined) found.push({ block, rows: found.length === 0 ? [...before, row] : [row] })
    else (found.at(-1)?.rows ?? before).push(row)
  }
  return found
}

function sectionOf(
  { block, rows }: { block: Block; rows: Row[] },
  { ref, closingOn, dueOn }: { ref: string | null; closingOn: CalendarDate | null; dueOn: CalendarDate | null },
  notices: ImportNotice[],
): SourceSection | null {
  const { unit, headings } = block
  const movements: SourceMovement[] = []
  let columns: Columns<keyof Block['headings']> | null = null
  for (const row of rows) {
    const header = findColumns(row.cells.map(textOf), headings)
    if (header !== null) {
      columns = header
      continue
    }
    if (columns === null) continue
    const movement = readMovement(row, columns, block, closingOn)
    if (movement === null) notices.push(unreadableRow(row.locator))
    else if (movement !== 'text') movements.push(movement)
  }
  if (columns === null) return null
  const amountOf = (label: RegExp) =>
    valuesAfter(rows, label)
      .map((cell) => amountIn(cell, unit))
      .find((minor) => minor !== null) ?? null
  const [total, minimum] = [amountOf(/^monto facturado\b/), amountOf(/^pago minimo\b/)]
  const statement = statementOf(unit, { closingOn, dueOn, total, minimum })
  if (total !== null && statement === null) notices.push({ code: 'row_unreadable', locator: 'Resumen' })
  return {
    account: { ref, unit, products: ['credit_card'] },
    ...{ period: null, opening: null, closing: total === null ? null : toMoney(unit, total), statement, movements },
  }
}

function parse({ content }: SourceDocument): Result<ParsedSource> {
  const rows = rowsOf(content, BLOCKS[0].headings)
  const dateAfter = (label: RegExp) =>
    valuesAfter(rows, label)
      .map(parseDate)
      .find((date) => date !== null) ?? null
  const closingOn = dateAfter(/^fecha de facturacion\b/)
  const card = valuesAfter(rows, /^(n[°ºo.]* (de )?)?tarjeta( de credito)?\b/)
    .map(textOf)
    .find((text) => /(^|[\sxX*-])\d{4}$/.test(text))
  const shared = { ref: card === undefined ? null : lastDigits(card), closingOn, dueOn: dateAfter(/^pagar hasta\b/) }
  const notices: ImportNotice[] = []
  const sections = blocksOf(rows).flatMap((block) => sectionOf(block, shared, notices) ?? [])
  return sections.length === 0
    ? fail('format_unrecognized', 'columns')
    : ok({ issuedOn: closingOn, sections, notices: notices.slice(0, 200) })
}

function recognizes({ content }: SourceDocument) {
  const rows = rowsOf(content, BLOCKS[0].headings)
  const known = BLOCKS.some(({ headings }) =>
    rows.some(({ cells }) => findColumns(cells.map(textOf), headings) !== null),
  )
  if (!known) return null
  return mentions(content, BANK) ? 'certain' : 'possible'
}

const PRODUCTS = { channel: 'file', products: ['credit_card'] } satisfies Partial<SourceProfile>

export const cardAdapter = (
  profile: Pick<SourceProfile, 'id' | 'label' | 'formats' | 'evidence'>,
): SourceAdapter<SourceDocument> => ({
  profile: { ...profile, ...PRODUCTS, provides: ['movements', 'statement', 'installments', 'foreign_currency'] },
  ...{ version: 1, recognizes, parse },
})

/** El estado de cuenta en PDF. Sigue el modelo público; que el banco lo use sin cambios no está comprobado. */
export const cardStatementAdapter = (
  profile: Pick<SourceProfile, 'id' | 'label' | 'evidence'>,
): SourceAdapter<SourceDocument> => ({
  profile: {
    ...profile,
    ...PRODUCTS,
    ...{ formats: ['pdf'], provides: ['movements', 'statement', 'installments', 'balances'] },
  },
  version: 1,
  recognizes: ({ content }) => (isCardStatement(content) ? (mentions(content, BANK) ? 'certain' : 'possible') : null),
  parse: ({ content }) => parseCardStatement(content),
})
