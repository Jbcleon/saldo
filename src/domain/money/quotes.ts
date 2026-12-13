import {
  type AppliedQuote,
  type CalendarDate,
  CalendarDateSchema,
  type FxQuote,
  FxQuoteSchema,
  type UnitCode,
} from '@/contracts'
import { Fault } from '../fault'

/** La fuente declarada por el comando debe coincidir con una lectura oficial confiable del servidor. */
export function assertOfficialQuote(fx: FxQuote, trusted: readonly FxQuote[]) {
  if (
    fx.source === 'official' &&
    !trusted.some(
      (q) =>
        q.source === 'official' &&
        q.provider === fx.provider &&
        q.base === fx.base &&
        q.quote === fx.quote &&
        q.date === fx.date &&
        q.rate === fx.rate &&
        q.reference === fx.reference,
    )
  ) {
    throw new Fault('review_required', 'official_quote_unverified')
  }
}

export type QuoteApplicability = AppliedQuote['role']

/**
 * Orden de preferencia entre cotizaciones del mismo par: la tasa efectiva documentada de la operación, la oficial, la
 * efectiva sin documentar y la manual. La UF no tiene tasa efectiva: siempre vale la oficial.
 */
function rank({ base, source, reference }: FxQuote) {
  if (source === 'official') return 1
  if (source === 'manual') return 3
  return reference !== null && base !== 'CLF' ? 0 : 2
}

/** Elige la cotización de un par. No invierte tasas ni decide entre dos de la misma preferencia. */
export function preferredQuote(quotes: readonly FxQuote[], base: UnitCode, quote: UnitCode): FxQuote | undefined {
  const [first, second] = quotes
    .filter((fx) => fx.base === base && fx.quote === quote)
    .sort((a, b) => rank(a) - rank(b))
  if (first !== undefined && second !== undefined && rank(first) === rank(second)) {
    throw new Fault('invalid_input', `duplicated_quote ${base}/${quote}`)
  }
  return first
}

/**
 * Política por fuente: operación, manual y UF SII exigen fecha exacta. Solo el dólar observado (USD/CLP del BCCh) admite
 * arrastre, y solo en fines de semana, desde la publicación del viernes. Las demás monedas, los feriados y otras brechas
 * van a revisión.
 * `date` es fecha de vigencia del valor publicado, no fecha de descarga ni fecha de anuncio.
 */
export function quoteApplicability(fx: FxQuote, on: CalendarDate): QuoteApplicability {
  if (!CalendarDateSchema.safeParse(on).success || !FxQuoteSchema.safeParse(fx).success)
    throw new Fault('invalid_input', 'quote')
  if (fx.date > on) throw new Fault('review_required', 'future_quote')
  if (fx.quote === 'CLF') throw new Fault('review_required', 'official_uf_cross_quote_required')
  if (fx.base === 'CLF') {
    if (fx.source !== 'official' || fx.provider !== 'sii_uf' || fx.quote !== 'CLP' || fx.reference === null) {
      throw new Fault('review_required', 'official_uf_required')
    }
    if (fx.date !== on) throw new Fault('review_required', 'uf_date')
    return 'current'
  }
  if (fx.source === 'official' && (fx.provider !== 'bcch_fx' || fx.reference === null)) {
    throw new Fault('review_required', 'official_source_required')
  }
  if (fx.date === on) return 'current'
  const observedDollar =
    fx.source === 'official' && fx.provider === 'bcch_fx' && fx.base === 'USD' && fx.quote === 'CLP'
  if (!observedDollar) throw new Fault('review_required', 'quote_date')
  const publication = new Date(`${fx.date}T00:00:00Z`)
  const applicable = new Date(`${on}T00:00:00Z`)
  const days = (applicable.getTime() - publication.getTime()) / 86400000
  if (publication.getUTCDay() !== 5 || days < 1 || days > 2) throw new Fault('review_required', 'publication_gap')
  return 'reference'
}
