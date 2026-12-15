import type { DocumentContent, TextLine } from '@/application/ingestion/adapters'
import {
  type CalendarDate,
  fail,
  type ImportNotice,
  type MovementNature,
  ok,
  type ParsedSource,
  type Result,
  type SourceMovement,
} from '@/contracts'
import { foldText } from '@/domain/ingestion/text'
import { lastDigits, movementOf, statementOf, unreadableRow } from '../rows'
import { parseAmount, parseDate, toMoney } from '../values'

/*
 * Estado de cuenta de tarjeta según el modelo público del Ministerio de Economía para el reglamento de información al
 * consumidor. Está en pesos, también lo comprado en otra moneda. El modelo fija las secciones y los datos de cada operación,
 * no su posición exacta, así que cada dato se reconoce por su forma.
 *
 * https://pac.economia.gob.cl/wp-content/uploads/2025/01/Modelo-Estado-de-Cuenta.pdf
 */

const DATE = /^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/
const AMOUNT = /^[-−]?\s*\$\s*[-−]?\s*[\d.]+$/
const SECTION = /^(\d)\.\s/
const NATURES: Readonly<Record<string, MovementNature>> = {
  ...{ 2: 'purchase', 3: 'purchase', 4: 'other', 5: 'interest', 6: 'fee', 7: 'tax', 8: 'card_payment' },
}

const clp = (text: string | undefined) => (text === undefined ? null : parseAmount(text, 'CLP'))
const amountsOf = (line: TextLine) => line.flatMap(({ text }) => (AMOUNT.test(text) ? [text] : []))

/** Lo que está a la derecha de una etiqueta o, si es un título, justo debajo de ella. */
function labelled(lines: readonly TextLine[], label: RegExp, value: RegExp): string | null {
  for (const [index, line] of lines.entries()) {
    const title = line.find(({ text }) => label.test(foldText(text)))
    if (title === undefined) continue
    const right = line.find(({ from, text }) => from >= title.to && value.test(text.replace(/\s+/g, '')))
    if (right !== undefined) return right.text
    const middle = (title.from + title.to) / 2
    for (const below of lines.slice(index + 1, index + 4)) {
      const found = below.find(
        ({ from, to, text }) =>
          value.test(text.replace(/\s+/g, '')) && Math.abs((from + to) / 2 - middle) < title.to - title.from,
      )
      if (found !== undefined) return found.text
    }
  }
  return null
}

/** Una compra en cuotas cobra la del mes. Su total solo sirve si no trae intereses: Saldo reparte el precio, no un interés. */
function installmentOf(text: string | undefined, price: bigint | null, total: bigint | null) {
  const [, number, count] = text?.match(/^(\d{1,2})\/(\d{1,2})$/) ?? []
  if (count === undefined || Number(count) < 2) return null
  const exact = price !== null && price === total ? toMoney('CLP', price) : null
  return { part: 'one' as const, number: Number(number), count: Number(count), total: exact }
}

function natureOf(section: string, description: string, minor: bigint): MovementNature {
  const text = foldText(description)
  if (section === '8') return /\b(pago|cancelado|abono en cuenta)\b/.test(text) ? 'card_payment' : 'other'
  if (minor > 0n) return 'refund'
  return /\bavance\b/.test(text) ? 'withdrawal' : (NATURES[section] ?? 'other')
}

function movementsOf(content: Extract<DocumentContent, { kind: 'text' }>, notices: ImportNotice[]) {
  const movements: SourceMovement[] = []
  const totals = new Map<string, bigint | null>()
  let section = ''
  for (const [page, lines] of content.pages.entries()) {
    for (const [index, line] of lines.entries()) {
      const title = line[0]?.text.match(SECTION)?.[1]
      if (title !== undefined) {
        section = title
        if (!totals.has(title)) totals.set(title, clp(amountsOf(line).at(-1)))
        continue
      }
      const at = line.findIndex(({ text }) => DATE.test(text))
      if (section === '' || section === '9' || at === -1) continue
      const locator = `Página ${page + 1}, línea ${index + 1}`
      const rest = line.slice(at + 1)
      const amounts = amountsOf(rest)
      const charge = clp(amounts.at(-1))
      const occurredOn = parseDate(line[at]?.text ?? '')
      // Entre la fecha y el primer importe: la referencia, si está, y la descripción.
      const words = rest
        .slice(
          0,
          rest.findIndex(({ text }) => AMOUNT.test(text)),
        )
        .map(({ text }) => text)
        .filter((text) => !/^[\d ]+$/.test(text) && !/^tasa int/i.test(text) && !/^(cargo|abono)$/i.test(text))
      const description = words.join(' ')
      const quota = rest.find(({ text }) => /^\d{1,2}\/\d{1,2}$/.test(text))?.text
      const [price, total] = amounts.length >= 3 ? [clp(amounts[0]), clp(amounts[1])] : [null, null]
      const movement =
        charge === null || occurredOn === null
          ? null
          : movementOf({
              ...{ unit: 'CLP', minor: -charge, occurredOn, description, locator },
              nature: natureOf(section, description, -charge),
              installment: installmentOf(quota, price, total),
            })
      if (movement === null) notices.push(unreadableRow(locator))
      else movements.push(movement)
    }
  }
  return { movements, pending: totals.get('1') ?? null, total: totals.get('9') ?? null }
}

/** Si tiene la estructura del modelo. No dice de qué emisor es. */
export const isCardStatement = (content: DocumentContent) =>
  content.kind === 'text' &&
  content.pages.some((lines) => lines.some((line) => /^9\.\s*total a pagar/.test(foldText(line[0]?.text ?? '')))) &&
  content.pages.some((lines) => lines.some((line) => /^1\.\s*monto pendiente/.test(foldText(line[0]?.text ?? ''))))

const spaced = (text: string | null): CalendarDate | null =>
  text === null ? null : parseDate(text.replace(/\s+/g, ''))

export function parseCardStatement(content: DocumentContent): Result<ParsedSource> {
  if (content.kind !== 'text' || !isCardStatement(content)) return fail('format_unrecognized')
  const lines = content.pages.flat()
  const notices: ImportNotice[] = []
  const { movements, pending, total } = movementsOf(content, notices)
  const closingOn = spaced(labelled(lines, /^fecha del? estado de cuenta/, DATE))
  const dueOn = spaced(labelled(lines, /^pagar hasta/, DATE))
  const minimum = lines
    .flatMap((line) => line.map(({ text }) => text.match(/pago m[ií]nimo es de (\$\s?[\d.]+\d)/i)?.[1]))
    .find((text) => text !== undefined)
  const statement = statementOf('CLP', { closingOn, dueOn, total, minimum: clp(minimum) })
  if (statement === null) notices.push({ code: 'row_unreadable', locator: 'Resumen' })
  const period = labelled(lines, /^periodo de facturacion/, /^\d/)
  const [from = null, to = null] = (period ?? '').split(/\s+al\s+/).map(spaced)
  return ok({
    issuedOn: closingOn,
    sections: [
      {
        account: {
          ref: lastDigits(labelled(lines, /tarjeta de credito$/, /\d{4}$/) ?? ''),
          ...{ unit: 'CLP', products: ['credit_card'] },
        },
        period: from !== null && to !== null && from <= to ? { from, to } : null,
        opening: pending === null ? null : toMoney('CLP', pending),
        closing: total === null ? null : toMoney('CLP', total),
        ...{ statement, movements },
      },
    ],
    notices: notices.slice(0, 200),
  })
}
