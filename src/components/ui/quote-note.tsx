import type { AppliedQuote } from '@/contracts'
import { Detail } from './detail'
import { formatFullDay } from './format'

const PROVIDER = { bcch_fx: 'Banco Central de Chile', sii_uf: 'SII' } as const
const SOURCE = { operation: 'la operación', official: 'publicación oficial', manual: 'ingreso manual' } as const

const rate = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 12 })

/** Una cotización de referencia es anterior a la fecha en que se aplicó: se muestra con su fecha y procedencia. */
export function QuoteNote({ applied }: { applied: AppliedQuote | null }) {
  if (applied?.role !== 'reference') return null
  const { quote } = applied
  const origin = [quote.provider ? PROVIDER[quote.provider] : SOURCE[quote.source], quote.reference]
  return (
    <Detail label="Cotización de referencia" compact>
      Cotización de referencia del {formatFullDay(quote.date)}: 1 {quote.base} ={' '}
      {rate.format(quote.rate as Intl.StringNumericLiteral)} {quote.quote}. Fuente: {origin.filter(Boolean).join(', ')}.
    </Detail>
  )
}
