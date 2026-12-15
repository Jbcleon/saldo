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
} from '@/contracts'
import { foldText } from '@/domain/ingestion/text'
import {
  type Columns,
  findColumns,
  lastDigits,
  mentions,
  movementOf,
  type Row,
  rowsOf,
  textOf,
  unreadableRow,
  valuesAfter,
} from '../../rows'
import { parseAmount, parseDate, parseDayMonth, toMoney } from '../../values'
import { accountNature, BANK } from './wording'

/*
 * Cartola de cuenta. Estructura descrita por proyectos públicos que la leen; aquí no se comprobó con un documento del banco:
 *
 * - https://github.com/JoZeuZz/wealthfolio-chile (docs/BANK_FORMATS.md)
 * - https://penso.money/blog/como-leer-tu-cartola-banco-de-chile
 *
 * Antes de la tabla hay bloques con la fecha de emisión y los saldos. Las fechas de los movimientos no traen el año, la primera
 * fila es el saldo inicial, la última el final, y el saldo solo aparece en algunas.
 */

const HEADINGS = {
  date: /^fecha$/,
  description: /^descripcion$/,
  out: /^cargos?( \(pesos\))?$/,
  in: /^abonos?( \(pesos\))?$/,
  balance: /^saldo( \(pesos\))?$/,
}
const CHANNEL = /^canal o sucursal$/

const zeroAsEmpty = (cell: Cell | undefined) => {
  const minor = parseAmount(cell ?? null, 'CLP')
  return minor === 0n ? null : minor
}

type Tally = { movements: SourceMovement[]; opening: bigint | null; closing: bigint | null }

function readRow({ cells, locator }: Row, at: Columns<keyof typeof HEADINGS>, until: CalendarDate, tally: Tally) {
  const [dated, out, into] = [cells[at.date] ?? null, cells[at.out] ?? null, cells[at.in] ?? null]
  const description = textOf(cells[at.description])
  const balance = parseAmount(cells[at.balance] ?? null, 'CLP')
  const label = foldText(description)
  if (label === 'saldo inicial' || label === 'saldo final') {
    if (label === 'saldo inicial') tally.opening ??= balance
    else tally.closing = balance
    return true
  }
  // Sin fecha ni importes es texto, como el pie legal.
  const occurredOn = parseDate(dated) ?? parseDayMonth(dated, until)
  const [charge, credit] = [zeroAsEmpty(out), zeroAsEmpty(into)]
  if (occurredOn === null && charge === null && credit === null) return true
  const amount = charge === null ? credit : credit === null ? -charge : null
  // Un signo en la columna equivocada cambiaría el sentido: no se interpreta.
  if (occurredOn === null || amount === null || (charge ?? credit ?? 0n) < 0n) return false
  const movement = movementOf({
    ...{ unit: 'CLP', minor: amount, occurredOn, description, locator },
    nature: accountNature(description),
  })
  if (movement !== null) tally.movements.push(movement)
  return movement !== null
}

function parse({ content }: SourceDocument): Result<ParsedSource> {
  const rows = rowsOf(content, HEADINGS)
  const issuedOn = valuesAfter(rows, /^fecha de emision/)
    .map(parseDate)
    .find((date) => date !== null)
  // Sin la fecha de emisión no se sabe de qué año son los movimientos.
  if (issuedOn === undefined || issuedOn === null) return fail('format_unrecognized', 'issued_on')
  const tally: Tally = { movements: [], opening: null, closing: null }
  const notices: ImportNotice[] = []
  let columns: Columns<keyof typeof HEADINGS> | null = null
  for (const row of rows) {
    const header = findColumns(row.cells.map(textOf), HEADINGS)
    if (header !== null) columns = header
    else if (columns !== null && !readRow(row, columns, issuedOn, tally)) notices.push(unreadableRow(row.locator))
  }
  if (columns === null) return fail('format_unrecognized', 'columns')
  const { movements, opening, closing } = tally
  const account = valuesAfter(rows, /^(n[°ºo.]* (de )?)?cuenta( corriente| vista)?( n[°ºo.]*)?( ?:.*)?$/)
    .map((cell) => (cell?.kind === 'number' ? cell.value : textOf(cell)))
    .find((text) => /^[\d-]{6,}$/.test(text))
  return ok({
    issuedOn,
    sections: [
      {
        account: {
          ref: account === undefined ? null : lastDigits(account),
          ...{ unit: 'CLP', products: ['checking', 'demand'] },
        },
        period: null,
        opening: opening === null ? null : toMoney('CLP', opening),
        closing: closing === null ? null : toMoney('CLP', closing),
        ...{ statement: null, movements },
      },
    ],
    notices: notices.slice(0, 200),
  })
}

function recognizes({ content }: SourceDocument) {
  const header = rowsOf(content, HEADINGS).find(({ cells }) => findColumns(cells.map(textOf), HEADINGS) !== null)
  if (header === undefined) return null
  const channel = header.cells.some((cell) => CHANNEL.test(foldText(textOf(cell))))
  if (mentions(content, BANK)) return 'certain'
  return channel || content.kind === 'text' ? 'possible' : null
}

/** La misma tabla llega como la planilla que entrega el banco, guardada en otro formato o en PDF. */
export const accountAdapter = (
  profile: Pick<SourceProfile, 'id' | 'label' | 'formats' | 'evidence'>,
): SourceAdapter<SourceDocument> => ({
  profile: { ...profile, channel: 'file', products: ['checking', 'demand'], provides: ['movements', 'balances'] },
  ...{ version: 1, recognizes, parse },
})
