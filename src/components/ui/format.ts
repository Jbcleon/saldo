import { type CalendarDate, type GapReason, type Money, type ProductKind, toDecimalString } from '@/contracts'

const formatters = new Map<Money['unit'], Intl.NumberFormat>()

function formatter(unit: Money['unit'], scale: number): Intl.NumberFormat {
  let cached = formatters.get(unit)
  if (!cached) {
    cached = new Intl.NumberFormat('es-CL', {
      ...(unit === 'CLF' ? {} : { style: 'currency', currency: unit }),
      minimumFractionDigits: scale,
      maximumFractionDigits: scale,
    })
    formatters.set(unit, cached)
  }
  return cached
}

/**
 * El signo va delante del símbolo (`−$500`), como en las cartolas chilenas, y no en medio como en CLDR.
 * `format` recibe el decimal como texto: el importe nunca pasa por `number`.
 */
export function formatMoney(value: Money, options: { sign?: boolean } = {}): string {
  const decimal = toDecimalString(value)
  const negative = decimal.startsWith('-')
  const digits = formatter(value.unit, value.scale).format(
    (negative ? decimal.slice(1) : decimal) as Intl.StringNumericLiteral,
  )
  const sign = negative ? '\u2212' : options.sign && value.minor !== '0' ? '+' : ''
  return `${sign}${value.unit === 'CLF' ? 'UF\u00a0' : ''}${digits}`
}

// Una fecha civil no tiene zona: se interpreta y se muestra en UTC para que no cambie de día.
const day = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', timeZone: 'UTC' })
const fullDay = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const month = new Intl.DateTimeFormat('es-CL', { month: 'long', timeZone: 'UTC' })
const asDate = (date: CalendarDate) => new Date(`${date}T00:00:00Z`)

export const formatDay = (date: CalendarDate) => day.format(asDate(date))
export const formatFullDay = (date: CalendarDate) => fullDay.format(asDate(date))
export const formatMonth = (date: CalendarDate) => month.format(asDate(date))

export const GAP_LABEL: Record<GapReason, string> = {
  opening_unknown: 'falta un saldo inicial',
  fx_missing: 'falta un tipo de cambio',
  pending_review: 'hay movimientos por revisar',
  source_outdated: 'hay datos desactualizados',
  reference_quote: 'se usa una cotización de referencia anterior',
  issuer_unconfirmed: 'falta la confirmación del emisor',
  projected: 'algunos importes son proyecciones',
  not_tracked: 'no se registra todavía',
}

export const PRODUCT_LABEL: Record<ProductKind, string> = {
  checking: 'Cuenta corriente',
  demand: 'Cuenta vista',
  cash: 'Efectivo',
  savings: 'Ahorro',
  investment: 'Inversión',
  physical_asset: 'Bien físico',
  loan_granted: 'Préstamo otorgado',
  credit_card: 'Tarjeta de crédito',
  personal_loan: 'Préstamo personal',
  consumer_loan: 'Crédito de consumo',
  mortgage: 'Crédito hipotecario',
}
