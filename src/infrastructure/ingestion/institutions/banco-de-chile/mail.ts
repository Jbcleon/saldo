import { civilDate } from '@/application/dates'
import type { MailMessage, SourceAdapter } from '@/application/ingestion/adapters'
import { fail, type MovementNature, ok, type ProductKind, type SourceMovement, type SourceProfile } from '@/contracts'
import { foldText } from '@/domain/ingestion/text'
import { movementOf } from '../../rows'
import { parseAmount, parseDate, parseLongDate } from '../../values'

/*
 * Avisos por correo. Remitentes, asuntos y frases descritos por https://github.com/eti-calde/chauchometro y
 * https://github.com/tovalh/finmail; aquí no se comprobaron con un correo del banco. Un aviso es provisional: la cartola
 * confirma después el importe y la fecha de contabilización.
 */

const DOMAIN = /@(?:[a-z0-9-]+\.)*bancochile\.cl$/
/** Más que esto no es un aviso. Acota también el trabajo de los patrones. */
const MAX_TEXT = 20_000

type Notice = {
  readonly subject: RegExp
  /** Grupos: `amount` y, si el aviso los trae, `ref`, `product`, `place`, `date` y `count`. */
  readonly text: RegExp
  readonly direction: 'in' | 'out'
  readonly nature: MovementNature
  readonly describe: (place: string) => string
}

const AMOUNT = '(?<amount>(?:US)?\\$ ?[\\d.,]*\\d)'
const REF = '\\*{2,}(?<ref>\\d{4})'
const ON = '(?<date>\\d{2}/\\d{2}/\\d{4})'
const PLACE = '(?<place>[^\\n]{1,100}?)'

/** Compras, giros y transferencias: lo que describen esos proyectos. */
const DESCRIBED: readonly Notice[] = [
  {
    subject: /^(cargo en cuenta|compra realizada con tu tarjeta)/,
    text: new RegExp(
      `compra por ${AMOUNT}(?: en (?<count>\\d{1,2}) cuotas)? con (?:cargo a )?(?<product>Cuenta|Tarjeta de Crédito) ${REF} en ${PLACE} el ${ON}`,
      'i',
    ),
    ...{ direction: 'out', nature: 'purchase', describe: (place) => place },
  },
  {
    subject: /^(cargo en cuenta|giro con tarjeta de debito)/,
    text: new RegExp(`giro en Cajero por ${AMOUNT} con cargo a (?<product>Cuenta) ${REF} el ${ON}`, 'i'),
    ...{ direction: 'out', nature: 'withdrawal', describe: () => 'Giro en cajero' },
  },
  {
    subject: /^transferencia (realizada|a terceros)/,
    text: new RegExp(`Nombre y Apellido:? ${PLACE}\\s*\\n[\\s\\S]{0,2000}?Monto:? ${AMOUNT}`, 'i'),
    ...{ direction: 'out', nature: 'transfer', describe: (place) => `Transferencia a ${place}` },
  },
]

/** Abonos y pagos: los textos son supuestos, para probar el recorrido. */
const ASSUMED: readonly Notice[] = [
  {
    subject: /^abono en tu cuenta/,
    text: new RegExp(`abono por ${AMOUNT} en (?:tu )?(?<product>Cuenta) ${REF} de ${PLACE} el ${ON}`, 'i'),
    ...{ direction: 'in', nature: 'deposit', describe: (place) => `Abono de ${place}` },
  },
  {
    subject: /^pago de tarjeta/,
    text: new RegExp(`pago por ${AMOUNT} a (?:tu )?(?<product>Tarjeta de Crédito) ${REF} el ${ON}`, 'i'),
    ...{ direction: 'in', nature: 'card_payment', describe: () => 'Pago de tarjeta de crédito' },
  },
]

const ACCOUNT: ProductKind[] = ['checking', 'demand']

function read({ text, receivedAt }: MailMessage, { text: pattern, direction, nature, describe }: Notice) {
  const body = text.slice(0, MAX_TEXT).replace(/[^\S\n]+/g, ' ')
  const groups = body.match(pattern)?.groups
  if (groups === undefined) return null
  const { amount = '', ref = null, product = 'Cuenta', place = '', date, count } = groups
  const unit = /^US/i.test(amount) ? 'USD' : 'CLP'
  const minor = parseAmount(amount, unit, unit === 'USD' ? 'any' : 'es')
  const received = civilDate(new Date(receivedAt))
  const occurredOn = date === undefined ? (parseLongDate(body) ?? received) : parseDate(date)
  if (minor === null || minor <= 0n || occurredOn === null || occurredOn > received) return null
  const installment = count === undefined || Number(count) < 2 ? null : { part: 'whole' as const, count: Number(count) }
  const movement: SourceMovement | null = movementOf({
    ...{ unit, minor: direction === 'out' ? -minor : minor, occurredOn, nature, installment },
    ...{ description: describe(place.trim()), locator: 'Mensaje' },
  })
  const products: ProductKind[] = /^tarjeta/i.test(product) ? ['credit_card'] : ACCOUNT
  return movement === null ? null : ({ account: { ref, unit, products }, movement } as const)
}

const mailAdapter = (
  profile: Pick<SourceProfile, 'id' | 'label' | 'evidence' | 'products' | 'provides'>,
  notices: readonly Notice[],
): SourceAdapter<MailMessage> => ({
  profile: { ...profile, channel: 'email', formats: [] },
  version: 1,
  // Sin autenticar, cualquiera puede escribir el dominio del banco: ese mensaje no se lee.
  recognizes: ({ from, authenticated, subject }) =>
    authenticated &&
    DOMAIN.test(from.trim().toLowerCase()) &&
    notices.some((notice) => notice.subject.test(foldText(subject)))
      ? 'certain'
      : null,
  parse: (message) => {
    for (const notice of notices) {
      const found = notice.subject.test(foldText(message.subject)) ? read(message, notice) : null
      if (found === null) continue
      const { account, movement } = found
      const empty = { period: null, opening: null, closing: null, statement: null }
      return ok({ issuedOn: null, sections: [{ account, ...empty, movements: [movement] }], notices: [] })
    }
    return fail('format_unrecognized', 'notice')
  },
})

export const MAILS: readonly SourceAdapter<MailMessage>[] = [
  mailAdapter(
    {
      ...{ id: 'banco-de-chile.avisos' as SourceProfile['id'], label: 'Avisos de compras, giros y transferencias' },
      ...{ evidence: 'third_party', products: ['checking', 'demand', 'credit_card'] },
      provides: ['movements', 'installments', 'foreign_currency'],
    },
    DESCRIBED,
  ),
  mailAdapter(
    {
      ...{ id: 'banco-de-chile.avisos-abonos' as SourceProfile['id'], label: 'Avisos de abonos y pagos' },
      ...{ evidence: 'synthetic', products: ['checking', 'demand', 'credit_card'], provides: ['movements'] },
    },
    ASSUMED,
  ),
]
