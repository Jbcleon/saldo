import { civilDate } from '@/application/dates'
import type { MailMessage, SourceAdapter } from '@/application/ingestion/adapters'
import { fail, type MovementNature, ok, type ProductKind, type SourceMovement, type SourceProfile } from '@/contracts'
import { foldText } from '@/domain/ingestion/text'
import { PUBLIC_BANK_NOTIFICATION_SENDERS } from '../../mail/public-senders'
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
  readonly structured?: boolean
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

function read({ text, receivedAt }: MailMessage, { text: pattern, direction, nature, describe, structured }: Notice) {
  const body = text.slice(0, MAX_TEXT).replace(/[^\S\n]+/g, ' ')
  const normalized = structured
    ? body
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .join('\n')
    : body
  const groups = normalized.match(pattern)?.groups
  if (groups === undefined) return null
  const { amount = '', ref = null, product = 'Cuenta', place = '', date, longDate, count } = groups
  const unit = /^US/i.test(amount) ? 'USD' : 'CLP'
  const minor = parseAmount(amount, unit, unit === 'USD' ? 'any' : 'es')
  const received = civilDate(new Date(receivedAt))
  const occurredOn =
    longDate !== undefined
      ? parseLongDate(longDate)
      : date === undefined
        ? (parseLongDate(body) ?? received)
        : parseDate(date)
  if (minor === null || minor <= 0n || occurredOn === null || occurredOn > received) return null
  const installment = count === undefined || Number(count) < 2 ? null : { part: 'whole' as const, count: Number(count) }
  const movement: SourceMovement | null = movementOf({
    ...{ unit, minor: direction === 'out' ? -minor : minor, occurredOn, nature, installment },
    ...{ description: describe(place.trim()), locator: 'Mensaje' },
  })
  const products: ProductKind[] = /^tarjeta/i.test(product) ? ['credit_card'] : ACCOUNT
  const suffix = ref?.replace(/-/g, '').match(/\d{4}$/)?.[0] ?? null
  if (structured && !suffix) return null
  return movement === null ? null : ({ account: { ref: suffix, unit, products }, movement } as const)
}

const mailAdapter = (
  profile: Pick<SourceProfile, 'id' | 'label' | 'evidence' | 'products' | 'provides'>,
  notices: readonly Notice[],
  matchesSender: (from: string) => boolean = (from) => DOMAIN.test(from),
): SourceAdapter<MailMessage> => ({
  profile: { ...profile, channel: 'email', formats: [] },
  version: 1,
  // Sin autenticar, cualquiera puede escribir el dominio del banco: ese mensaje no se lee.
  recognizes: ({ from, authenticated, subject }) =>
    authenticated &&
    matchesSender(from.trim().toLowerCase()) &&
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

const EDWARDS_PURCHASES: readonly Notice[] = [
  {
    subject: /^(cargo en cuenta|compra con tarjeta de credito)[.\s]*$/,
    text: new RegExp(
      `compra por ${AMOUNT}(?: en (?<count>\\d{1,2}) cuotas)? con (?:cargo a )?(?<product>Cuenta|Tarjeta de Crédito) ${REF} en ${PLACE} el ${ON}`,
      'i',
    ),
    direction: 'out',
    nature: 'purchase',
    describe: (place) => place,
  },
]

const CLP_LINE = '(?<amount>\\$? ?[\\d.]+)'
const ACCOUNT_SUFFIX = '(?<ref>[\\d*-]{4,30})(?=[ .\\n]|$)'
const LONG_DATE_LINE = '(?<longDate>[^\\n]{1,100})'

const ADDITIONAL_CHILE_NOTICES: readonly Notice[] = [
  {
    subject: /^transferencias de fondos a (medio de pago fintoc|servipag ltda)[.\s]*$/,
    structured: true,
    text: new RegExp(
      `desde (?:tu |su |la )?(?<product>Cuenta Corriente) ${ACCOUNT_SUFFIX}[^\\n]*[\\s\\S]{0,1800}?` +
        `^fecha[ :|]+${ON}[ |]*$[\\s\\S]{0,1800}?^monto[ :|]+${CLP_LINE}[ |]*$`,
      'im',
    ),
    direction: 'out',
    nature: 'transfer',
    describe: () => 'Transferencia a medio de pago',
  },
  {
    subject: /^pago de tarjeta de credito nacional[.\s]*$/,
    structured: true,
    text: new RegExp(
      `^origen *$[\\s\\S]{0,200}?^n[°º] de cuenta[ :]+${ACCOUNT_SUFFIX} *$` +
        `[\\s\\S]{0,700}?^destino *$[\\s\\S]{0,700}?^monto[ :]+${CLP_LINE} *$` +
        `[\\s\\S]{0,300}?^fecha y hora[: ]*(?:\\n *)?${LONG_DATE_LINE}$`,
      'im',
    ),
    direction: 'out',
    nature: 'card_payment',
    describe: () => 'Pago de tarjeta de crédito',
  },
  {
    subject: /^aviso de transferencia de fondos[.\s]*$/,
    structured: true,
    text: new RegExp(
      `(?:transferencia recibida|a tu cuenta)[\\s\\S]{0,1800}?^fecha[ :]+${ON} *$` +
        `[\\s\\S]{0,1000}?^cuenta destino[ :]+(?<product>Cuenta Corriente|Cuenta Vista) *(?:\\n *)?${ACCOUNT_SUFFIX} *$` +
        `[\\s\\S]{0,700}?^monto[ :]+${CLP_LINE} *$`,
      'im',
    ),
    direction: 'in',
    nature: 'transfer',
    describe: () => 'Transferencia recibida',
  },
  {
    subject: /^comprobante de retiro deposito[.\s]*$/,
    structured: true,
    text: new RegExp(
      `^cuenta destino[ :]+${ACCOUNT_SUFFIX} *$[\\s\\S]{0,200}?^tipo cuenta[ :]+(?<product>Cuenta Corriente|Cuenta Vista) *$` +
        `[\\s\\S]{0,600}?^monto[ :]+${CLP_LINE} *$[\\s\\S]{0,300}?^fecha y hora[: ]*(?:\\n *)?${LONG_DATE_LINE}$`,
      'im',
    ),
    direction: 'in',
    nature: 'transfer',
    describe: () => 'Abono por retiro de depósito',
  },
]

const OWN_TRANSFER: SourceAdapter<MailMessage> = {
  profile: {
    id: 'banco-de-chile.transferencias-propias' as SourceProfile['id'],
    label: 'Transferencias entre tus cuentas',
    evidence: 'third_party',
    channel: 'email',
    formats: [],
    products: ['checking', 'demand', 'savings'],
    provides: ['movements'],
  },
  version: 1,
  recognizes: ({ from, authenticated, subject }) =>
    authenticated &&
    from.trim().toLowerCase() === PUBLIC_BANK_NOTIFICATION_SENDERS[1] &&
    /^transferencia entre mis cuentas[.\s]*$/.test(foldText(subject))
      ? 'certain'
      : null,
  parse: ({ text, receivedAt }) => {
    const body = text.slice(0, MAX_TEXT).replace(/[^\S\n]+/g, ' ')
    const origin = body.match(/^origen\s*\n([\s\S]{1,300}?)^destino[ \t]*$/im)?.[1] ?? ''
    const accountNumber = origin.match(/(?:n[uú]mero|n[°º]) de cuenta[ :]+([0-9-]+)/i)?.[1]?.replace(/-/g, '')
    const product = foldText(origin.match(/tipo de cuenta[ :]+([^\n]+)/i)?.[1] ?? '')
    const products: ProductKind[] = /cuenta corriente/.test(product)
      ? ['checking']
      : /cuenta (vista|a la vista)/.test(product)
        ? ['demand']
        : /cuenta (de )?ahorro/.test(product)
          ? ['savings']
          : []
    const amount = /^monto[ :]+(\$ ?[\d.]+)[ \t]*$/im.exec(body)?.[1] ?? ''
    const minor = parseAmount(amount, 'CLP', 'es')
    const dateLine = body.match(/^fecha[^\n]*\n([^\n]+)/im)?.[1] ?? ''
    const occurredOn = parseLongDate(dateLine)
    if (
      !accountNumber ||
      accountNumber.length < 4 ||
      !products.length ||
      minor === null ||
      minor <= 0n ||
      occurredOn === null ||
      occurredOn > civilDate(new Date(receivedAt))
    )
      return fail('format_unrecognized', 'notice')
    const movement = movementOf({
      unit: 'CLP',
      minor: -minor,
      occurredOn,
      nature: 'transfer',
      description: 'Transferencia entre tus cuentas',
      locator: 'Mensaje',
    })
    if (!movement) return fail('format_unrecognized', 'notice')
    return ok({
      issuedOn: null,
      sections: [
        {
          account: { ref: accountNumber.slice(-4), unit: 'CLP', products },
          period: null,
          opening: null,
          closing: null,
          statement: null,
          movements: [movement],
        },
      ],
      notices: [],
    })
  },
}

export const MAILS: readonly SourceAdapter<MailMessage>[] = [
  mailAdapter(
    {
      id: 'banco-de-chile.avisos-edwards' as SourceProfile['id'],
      label: 'Compras y cargos de Banco Edwards',
      evidence: 'third_party',
      products: ['checking', 'demand', 'credit_card'],
      provides: ['movements', 'installments', 'foreign_currency'],
    },
    EDWARDS_PURCHASES,
    (from) => from === PUBLIC_BANK_NOTIFICATION_SENDERS[0],
  ),
  mailAdapter(
    {
      id: 'banco-de-chile.avisos-adicionales' as SourceProfile['id'],
      label: 'Transferencias y pagos de Banco de Chile',
      evidence: 'third_party',
      products: ['checking', 'demand'],
      provides: ['movements'],
    },
    ADDITIONAL_CHILE_NOTICES,
    (from) => from === PUBLIC_BANK_NOTIFICATION_SENDERS[1],
  ),
  mailAdapter(
    {
      id: 'banco-de-chile.giros-edwards' as SourceProfile['id'],
      label: 'Giros de Banco Edwards',
      evidence: 'third_party',
      products: ['checking', 'demand'],
      provides: ['movements'],
    },
    [
      {
        subject: /^giro con tarjeta de debito[.\s]*$/,
        text: new RegExp(
          `giro en Cajero por ${AMOUNT} con (?:cargo )?a (?:tu )?(?<product>Cuenta) ${REF} (?:el )?${ON}`,
          'i',
        ),
        direction: 'out',
        nature: 'withdrawal',
        describe: () => 'Giro en cajero',
      },
    ],
    (from) => from === PUBLIC_BANK_NOTIFICATION_SENDERS[0],
  ),
  OWN_TRANSFER,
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
