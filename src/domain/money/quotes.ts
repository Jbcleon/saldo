import { type CalendarDate, CalendarDateSchema, type FxQuote, FxQuoteSchema } from '@/contracts'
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

/**
 * Política por fuente: operación/manual y UF SII exigen fecha exacta. BCCh admite arrastre solo en fines de semana,
 * desde la última publicación del viernes. Feriados u otras brechas necesitan calendario oficial y van a revisión.
 * `date` es fecha de vigencia del valor publicado, no fecha de descarga ni fecha de anuncio.
 */
export function quoteApplicability(fx: FxQuote, on: CalendarDate): 'current' | 'carried_forward' {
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
  if (fx.source !== 'official' || fx.provider !== 'bcch_fx') throw new Fault('review_required', 'quote_date')
  const publication = new Date(`${fx.date}T00:00:00Z`)
  const applicable = new Date(`${on}T00:00:00Z`)
  const days = (applicable.getTime() - publication.getTime()) / 86400000
  if (publication.getUTCDay() !== 5 || days < 1 || days > 2) throw new Fault('review_required', 'publication_gap')
  return 'carried_forward'
}
