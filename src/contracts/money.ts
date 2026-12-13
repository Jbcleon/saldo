import { z } from 'zod'
import { CalendarDateSchema } from './primitives'
import { UNIT_CODES, UNITS, type UnitCode } from './units'

const BIGINT_MAX = 2n ** 63n - 1n

/** Entero en unidades menores, como texto. Cabe en `bigint` de PostgreSQL y nunca pasa por `number`. */
export const MinorAmountSchema = z
  .string()
  .regex(/^(0|-?[1-9]\d{0,18})$/)
  // Zod evalúa el refinamiento aunque el patrón falle, y BigInt lanzaría con un texto inválido.
  .refine((value) => /^-?\d+$/.test(value) && BigInt(value) <= BIGINT_MAX && BigInt(value) >= -BIGINT_MAX, {
    message: 'out_of_range',
  })

/** Cantidad exacta en el borde (JSON). Dentro del dominio se opera con `bigint`. */
export const MoneySchema = z
  .strictObject({ unit: z.enum(UNIT_CODES), scale: z.number().int().min(0).max(12), minor: MinorAmountSchema })
  .refine((money) => UNITS[money.unit]?.scale === money.scale, { message: 'scale_mismatch', path: ['scale'] })
export type Money = z.infer<typeof MoneySchema>

/** Agregado exacto, hasta 78 dígitos enteros. No es un importe admitido en una partida o posición. */
export const AggregateMoneySchema = z
  .strictObject({
    unit: z.enum(UNIT_CODES),
    scale: z.number().int().min(0).max(12),
    minor: z.string().regex(/^(0|-?[1-9]\d{0,77})$/),
  })
  .refine((value) => UNITS[value.unit].scale === value.scale, { message: 'scale_mismatch', path: ['scale'] })
export type AggregateMoney = z.infer<typeof AggregateMoneySchema>

export const PositiveMoneySchema = MoneySchema.refine((money) => /^[1-9]/.test(money.minor), {
  message: 'must_be_positive',
  path: ['minor'],
})

export function money(unit: UnitCode, minor: bigint): Money {
  return MoneySchema.parse({ unit, scale: UNITS[unit].scale, minor: minor.toString() })
}

/** Texto decimal exacto, apto para `Intl.NumberFormat.format()`: `-1050` USD → `-10.50`. */
export function toDecimalString({ minor, scale }: Money): string {
  const negative = minor.startsWith('-')
  const digits = (negative ? minor.slice(1) : minor).padStart(scale + 1, '0')
  const integer = digits.slice(0, digits.length - scale)
  return `${negative ? '-' : ''}${integer}${scale > 0 ? `.${digits.slice(-scale)}` : ''}`
}

/**
 * Cotización: 1 `base` = `rate` `quote`. Se guarda siempre junto a la cantidad original.
 * `source` indica la procedencia: `operation` es la tasa efectiva de la operación, no una de mercado. Con `reference` está
 * documentada, y entonces tiene prioridad sobre la oficial. Una oficial anterior al hecho es una cotización de
 * referencia: se reconoce porque `date` es anterior a la fecha del asiento, y conserva su procedencia.
 */
export const FxQuoteSchema = z
  .strictObject({
    base: z.enum(UNIT_CODES),
    quote: z.enum(UNIT_CODES),
    rate: z.string().regex(/^(?=.*[1-9])(0|[1-9]\d{0,11})(\.\d{1,12})?$/),
    date: CalendarDateSchema,
    source: z.enum(['operation', 'official', 'manual']),
    reference: z.string().max(200).nullable(),
    /** Fuente oficial reconocida por una política temporal del dominio. */
    provider: z.enum(['sii_uf', 'bcch_fx']).optional(),
  })
  .refine((fx) => fx.base !== fx.quote, { message: 'same_unit', path: ['quote'] })
export type FxQuote = z.infer<typeof FxQuoteSchema>
