import { z } from 'zod'
import { ENTRY_KINDS, PRODUCT_KINDS } from './ledger'
import { AggregateMoneySchema, FxQuoteSchema, MoneySchema } from './money'
import { AccountIdSchema, CalendarDateSchema, EntryIdSchema, InstantSchema, LabelSchema } from './primitives'
import { UNIT_CODES } from './units'

export const GAP_REASONS = [
  'opening_unknown',
  'fx_missing',
  'pending_review',
  'source_outdated',
  /** Se usó la última publicación oficial anterior, como el dólar observado del viernes en un fin de semana. */
  'reference_quote',
  'not_tracked',
] as const
export type GapReason = (typeof GAP_REASONS)[number]

/** Importe con su cobertura. Un dato faltante es `unknown`; nunca se muestra como cero. */
export const MeasuredMoneySchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('known'), value: MoneySchema }),
  z.strictObject({ state: z.literal('estimated'), value: MoneySchema, reasons: z.array(z.enum(GAP_REASONS)).min(1) }),
  z.strictObject({ state: z.literal('unknown'), reasons: z.array(z.enum(GAP_REASONS)).min(1) }),
])
export type MeasuredMoney = z.infer<typeof MeasuredMoneySchema>

export const MeasuredAggregateMoneySchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('known'), value: AggregateMoneySchema }),
  z.strictObject({
    state: z.literal('estimated'),
    value: AggregateMoneySchema,
    reasons: z.array(z.enum(GAP_REASONS)).min(1),
  }),
  z.strictObject({ state: z.literal('unknown'), reasons: z.array(z.enum(GAP_REASONS)).min(1) }),
])
export type MeasuredAggregateMoney = z.infer<typeof MeasuredAggregateMoneySchema>

/**
 * Cotización que respalda un importe, con su fecha, fuente y referencia. `reference` es una publicación oficial anterior a
 * la fecha en que se aplicó, como el dólar observado del viernes en un fin de semana; nunca se presenta como actual.
 */
export const AppliedQuoteSchema = z.strictObject({ quote: FxQuoteSchema, role: z.enum(['current', 'reference']) })
export type AppliedQuote = z.infer<typeof AppliedQuoteSchema>

type Measured = MeasuredMoney | MeasuredAggregateMoney
const isReferenced = (measured: Measured) => measured.state !== 'known' && measured.reasons.includes('reference_quote')
const isReference = (applied: AppliedQuote | null) => applied?.role === 'reference'

export const AccountSummarySchema = z
  .strictObject({
    id: AccountIdSchema,
    name: LabelSchema,
    institution: LabelSchema.nullable(),
    productKind: z.enum(PRODUCT_KINDS),
    unit: z.enum(UNIT_CODES),
    /** Saldo natural en la unidad de la cuenta: en un pasivo, positivo es deuda. */
    balance: MeasuredMoneySchema,
    baseBalance: MeasuredMoneySchema,
    /** Cotización usada en `baseBalance`. `null` en la moneda base o si no hubo una aplicable. */
    baseQuote: AppliedQuoteSchema.nullable(),
    status: z.enum(['open', 'closed']),
    lastPostedOn: CalendarDateSchema.nullable(),
  })
  .refine((account) => isReferenced(account.baseBalance) === isReference(account.baseQuote), {
    message: 'reference_quote',
    path: ['baseQuote'],
  })
export type AccountSummary = z.infer<typeof AccountSummarySchema>

export const MOVEMENT_STATUSES = ['needs_review', 'provisional', 'confirmed', 'reconciled', 'reversed'] as const

export const MovementSchema = z.strictObject({
  id: z.uuid(),
  /** `null` mientras no exista un asiento confirmado. */
  entryId: EntryIdSchema.nullable(),
  kind: z.enum(ENTRY_KINDS),
  status: z.enum(MOVEMENT_STATUSES),
  occurredOn: CalendarDateSchema,
  postedOn: CalendarDateSchema.nullable(),
  description: LabelSchema,
  accountId: AccountIdSchema,
  accountName: LabelSchema,
  counterAccountName: LabelSchema.nullable(),
  category: LabelSchema.nullable(),
  /** Efecto en el patrimonio visible de la cuenta: negativo si sale dinero o aumenta la deuda. */
  amount: MoneySchema,
  /**
   * Cotizaciones distintas de las partidas del asiento, en su orden, aunque la otra moneda sea la de la contrapartida.
   * Vacía si no hubo conversión, si trasladó costo histórico o si aún no hay asiento. En una reversión, `role` es el del
   * asiento original.
   */
  quotes: z.array(AppliedQuoteSchema).max(2),
})
export type Movement = z.infer<typeof MovementSchema>

export const MovementQuerySchema = z.strictObject({
  accountId: AccountIdSchema.nullable(),
  status: z.enum(MOVEMENT_STATUSES).nullable(),
  from: CalendarDateSchema.nullable(),
  to: CalendarDateSchema.nullable(),
  search: z.string().trim().max(120).nullable(),
  cursor: z.string().max(200).nullable(),
  limit: z.number().int().min(1).max(100),
})
export type MovementQuery = z.infer<typeof MovementQuerySchema>

export const MovementPageSchema = z.strictObject({
  items: z.array(MovementSchema),
  nextCursor: z.string().max(200).nullable(),
})
export type MovementPage = z.infer<typeof MovementPageSchema>

export const OverviewSchema = z
  .strictObject({
    generatedAt: InstantSchema,
    today: CalendarDateSchema,
    baseUnit: z.enum(UNIT_CODES),
    /** Dinero propio disponible de inmediato: sin cupos, inversiones ni bienes. */
    liquid: MeasuredAggregateMoneySchema,
    reserved: MeasuredAggregateMoneySchema,
    committed: MeasuredAggregateMoneySchema,
    free: MeasuredAggregateMoneySchema,
    netWorth: MeasuredAggregateMoneySchema,
    /** Valorización a hoy menos costo contable de los saldos en otra unidad. Ya está incluida en `netWorth`. */
    fxUnrealized: MeasuredAggregateMoneySchema,
    ufUnrealized: MeasuredAggregateMoneySchema,
    /** Cotizaciones usadas para valorizar a `today`, una por unidad. Las de cada hecho del mes están en sus movimientos. */
    quotes: z.array(AppliedQuoteSchema).max(16),
    month: z.strictObject({
      from: CalendarDateSchema,
      to: CalendarDateSchema,
      /** Ingresos y gastos ordinarios, sin diferencias de cambio. */
      income: MeasuredAggregateMoneySchema,
      expense: MeasuredAggregateMoneySchema,
      /** Ganancia menos pérdida de cambio realizada en el período. */
      fxRealized: MeasuredAggregateMoneySchema,
      /** Reajuste económico realizado de los saldos en UF. */
      ufRealized: MeasuredAggregateMoneySchema,
      /** Ajustes de redondeo de pagos en UF. Puede mostrarse junto a `ufRealized`, siempre con su desglose. */
      ufRounding: MeasuredAggregateMoneySchema,
    }),
    reviewCount: z.number().int().min(0),
  })
  .refine((view) => new Set(view.quotes.map(({ quote }) => quote.base)).size === view.quotes.length, {
    message: 'duplicated_quote',
    path: ['quotes'],
  })
  .refine(
    (view) =>
      view.quotes.some(isReference) ||
      ![view.liquid, view.reserved, view.committed, view.free, view.netWorth, view.fxUnrealized].some(isReferenced),
    { message: 'reference_quote', path: ['quotes'] },
  )
export type Overview = z.infer<typeof OverviewSchema>
