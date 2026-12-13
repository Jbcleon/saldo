import {
  type CalendarDate,
  type FxQuote,
  fail,
  type OperationBasis,
  type QuoteBasis,
  type RecordOperation,
  type Result,
  type UnitCode,
} from '@/contracts'
import { attempt } from '@/domain/fault'
import { effectiveQuote } from '@/domain/money'
import { preferredQuote } from '@/domain/money/quotes'

type Published = Pick<OperationBasis, 'bookUnit' | 'officialQuotes'>

const unitsOf = (operation: RecordOperation): UnitCode[] => {
  if ('amountOut' in operation) return [operation.amountOut.unit, operation.amountIn.unit]
  const portion = operation.type === 'refund' ? operation.historicalPortion : null
  return portion === null ? [operation.amount.unit] : [operation.amount.unit, portion.amount.unit]
}

/**
 * Agrega las publicaciones oficiales que la operación puede necesitar y que la persona no tiene por qué conocer. No elige
 * entre tasas: eso lo hace el motor, con el orden de preferencia aprobado.
 */
export function withOfficialQuotes(
  operation: RecordOperation,
  { bookUnit, officialQuotes = [] }: Published,
): RecordOperation {
  const units = new Set(unitsOf(operation))
  const declared = new Set(operation.fxQuotes.filter(({ source }) => source === 'official').map(({ base }) => base))
  const missing = officialQuotes.filter(
    ({ base, quote }) => quote === bookUnit && units.has(base) && !declared.has(base),
  )
  return missing.length === 0 ? operation : { ...operation, fxQuotes: [...operation.fxQuotes, ...missing] }
}

/** La cotización de una apertura, que solo admite una: la que el motor preferiría entre la aportada y la oficial. */
export const openingQuotes = (
  declared: readonly FxQuote[],
  unit: UnitCode,
  { bookUnit, officialQuotes }: QuoteBasis,
): Result<FxQuote[]> =>
  attempt(() => {
    const chosen = preferredQuote(
      [...declared, ...officialQuotes.filter((fx) => !declared.some((own) => own.source === fx.source))],
      unit,
      bookUnit,
    )
    return chosen === undefined ? [] : [chosen]
  })

/**
 * Agrega la tasa que resulta de los dos importes de un traspaso entre la moneda base y otra. Con `reference`, el
 * comprobante, tiene prioridad sobre la oficial; sin ella, solo se usa si no hay oficial. La UF no la admite: siempre vale
 * su publicación. Entre dos monedas extranjeras los importes no bastan para conocer el valor en pesos.
 */
export function withEffectiveRate(
  operation: RecordOperation,
  bookUnit: UnitCode,
  reference: string | null,
): Result<RecordOperation> {
  if (!('amountOut' in operation)) return fail('invalid_input', 'effective_rate')
  const { amountOut, amountIn, occurredOn } = operation
  if (amountOut.unit === amountIn.unit || [amountOut.unit, amountIn.unit].includes('CLF')) {
    return fail('invalid_input', 'effective_rate')
  }
  const [foreign, book] = amountOut.unit === bookUnit ? [amountIn, amountOut] : [amountOut, amountIn]
  if (book.unit !== bookUnit) return fail('invalid_input', 'effective_rate')
  return attempt(() => ({
    ...operation,
    fxQuotes: [...operation.fxQuotes, effectiveQuote(foreign, book, occurredOn as CalendarDate, reference)],
  }))
}
