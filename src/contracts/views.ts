import { z } from 'zod'
import { SplitSchema } from './commands'
import { EvidenceSchema, MOVEMENT_ORIGINS } from './institutions'
import {
  AccountPositionSchema,
  ENTRY_KINDS,
  JournalEntrySchema,
  PRODUCT_KINDS,
  RefundedSchema,
  SYSTEM_ACCOUNT_ROLES,
} from './ledger'
import { AggregateMoneySchema, FxQuoteSchema, MoneySchema } from './money'
import {
  AccountIdSchema,
  CalendarDateSchema,
  CategoryIdSchema,
  EntryIdSchema,
  InstantSchema,
  LabelSchema,
} from './primitives'
import { UNIT_CODES } from './units'

export const GAP_REASONS = [
  'opening_unknown',
  'fx_missing',
  'pending_review',
  'source_outdated',
  /** Se usó la última publicación oficial anterior, como el dólar observado del viernes en un fin de semana. */
  'reference_quote',
  /** Calculado con lo registrado; el emisor todavía no lo confirma. */
  'issuer_unconfirmed',
  /** El importe o su tasa pueden cambiar antes de la fecha prevista. */
  'projected',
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

/** Una cuenta con los datos que solo necesita su detalle. */
export const AccountDetailSchema = z
  .strictObject({
    account: AccountSummarySchema,
    openedOn: CalendarDateSchema,
    closedOn: CalendarDateSchema.nullable(),
    openingKnown: z.boolean(),
  })
  .refine((detail) => (detail.account.status === 'closed') === (detail.closedOn !== null), {
    message: 'closed_on',
    path: ['closedOn'],
  })
export type AccountDetail = z.infer<typeof AccountDetailSchema>

export const MOVEMENT_STATUSES = ['needs_review', 'provisional', 'confirmed', 'reconciled', 'reversed'] as const

export const MovementSchema = z.strictObject({
  id: z.uuid(),
  /** `null` mientras no exista un asiento confirmado. */
  entryId: EntryIdSchema.nullable(),
  kind: z.enum(ENTRY_KINDS),
  status: z.enum(MOVEMENT_STATUSES),
  origin: z.enum(MOVEMENT_ORIGINS),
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

/** Movimiento respaldado por una cartola, sin asiento asociado. */
export const StatementMovementSchema = z.strictObject({
  id: z.uuid(),
  occurredOn: CalendarDateSchema,
  description: LabelSchema,
  accountName: LabelSchema,
  counterAccountName: LabelSchema.nullable(),
  treatment: z.enum(['expense', 'income', 'own_transfer', 'unclassified', 'interest', 'shared_reimbursement']),
  category: LabelSchema.nullable().optional(),
  amount: MoneySchema,
})
export type StatementMovement = z.infer<typeof StatementMovementSchema>

export const StatementHistoryPageSchema = MovementPageSchema.extend({ items: z.array(StatementMovementSchema) })
export type StatementHistoryPage = z.infer<typeof StatementHistoryPageSchema>

export const StatementPeriodSchema = z.strictObject({ from: CalendarDateSchema, to: CalendarDateSchema })
export type StatementPeriod = z.infer<typeof StatementPeriodSchema>

const StatementTotalSchema = z.string().regex(/^(0|[1-9][0-9]{0,77})$/)
export const StatementTotalsSchema = z.strictObject({ income: StatementTotalSchema, expense: StatementTotalSchema })
export type StatementTotals = z.infer<typeof StatementTotalsSchema>

export const ExpenseReportQuerySchema = StatementPeriodSchema.extend({
  category: z.union([CategoryIdSchema, z.literal('sin-categoria')]).nullable(),
  unit: z.enum(UNIT_CODES).nullable(),
  page: z.number().int().min(1).max(10000),
})
export type ExpenseReportQuery = z.infer<typeof ExpenseReportQuerySchema>

export const ExpenseReportSchema = z.strictObject({
  groups: z.array(
    z.strictObject({
      categoryId: CategoryIdSchema.nullable(),
      amount: AggregateMoneySchema,
      historical: AggregateMoneySchema,
      count: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    }),
  ),
  items: z
    .array(
      z.strictObject({
        id: z.uuid(),
        date: CalendarDateSchema,
        description: LabelSchema,
        source: z.enum(['ledger', 'statement']),
        amount: MoneySchema,
      }),
    )
    .max(15),
})
export type ExpenseReport = z.infer<typeof ExpenseReportSchema>

export const StatementExpenseQuerySchema = z.strictObject({ statementId: z.uuid() })
export const StatementExpenseSchema = z.strictObject({
  id: z.uuid(),
  description: LabelSchema,
  date: CalendarDateSchema,
  account: LabelSchema,
  amount: MoneySchema,
  version: z.number().int().nonnegative(),
  categoryId: CategoryIdSchema.nullable(),
})
export type StatementExpense = z.infer<typeof StatementExpenseSchema>

export const ClassifyStatementExpenseSchema = StatementExpenseQuerySchema.extend({
  categoryId: CategoryIdSchema.nullable(),
  version: z.number().int().min(0).max(2147483646),
})
export type ClassifyStatementExpense = z.infer<typeof ClassifyStatementExpenseSchema>

export const StatementExpenseGroupsSchema = z.array(
  z.strictObject({ categoryId: CategoryIdSchema.nullable(), minor: StatementTotalSchema }),
)
export type StatementExpenseGroups = z.infer<typeof StatementExpenseGroupsSchema>

/** Un asiento con lo que se necesita para clasificarlo, devolverlo o revertirlo. */
export const EntryDetailSchema = z.strictObject({
  entry: JournalEntrySchema,
  /** Clasificación vigente; vacía si no tiene. */
  splits: z.array(SplitSchema).max(50),
  /** Devoluciones vigentes; `null` si el asiento no es un gasto. */
  refunded: RefundedSchema.nullable(),
  /** Documentos y avisos que lo respaldan; vacía si solo lo registró la persona o si se revirtió. */
  evidence: z.array(EvidenceSchema),
})
export type EntryDetail = z.infer<typeof EntryDetailSchema>

/**
 * Sumas de las cuentas nominales en un período, por fecha del hecho (`occurredOn`) y con ambos extremos incluidos. Débito
 * positivo, crédito negativo, en la unidad de contabilización. Las reversiones suman en su propia fecha.
 *
 * `unmeasuredFx` y `unmeasuredUf` reúnen las cuentas con cobertura desconocida de los asientos del período, sin contar un
 * asiento y su reversión cuando ambos caen dentro.
 */
export const PeriodTotalsSchema = z
  .strictObject({
    from: CalendarDateSchema,
    to: CalendarDateSchema,
    system: z.record(z.enum(SYSTEM_ACCOUNT_ROLES), AggregateMoneySchema),
    unmeasuredFx: z.array(AccountIdSchema),
    unmeasuredUf: z.array(AccountIdSchema),
  })
  .refine((period) => period.from <= period.to, { message: 'period', path: ['to'] })
export type PeriodTotals = z.infer<typeof PeriodTotalsSchema>

/**
 * Lo que la aplicación necesita para calcular `Overview`, leído en una sola instantánea. No trae importes valorizados:
 * la valorización y la cobertura son reglas del dominio.
 */
export const OverviewBasisSchema = z.strictObject({
  generatedAt: InstantSchema,
  /** Fecha civil en America/Santiago de `generatedAt`. */
  today: CalendarDateSchema,
  bookUnit: z.enum(UNIT_CODES),
  /** Todas las cuentas de producto, también las cerradas. */
  accounts: z.array(AccountPositionSchema),
  /** Publicaciones aplicables a `today`, con el mismo criterio que `OperationBasis`. */
  officialQuotes: z.array(FxQuoteSchema).max(16),
  /** Desde el primer día del mes hasta `today`. */
  month: PeriodTotalsSchema,
  /** Revisiones pendientes. */
  reviewCount: z.number().int().min(0),
})
export type OverviewBasis = z.infer<typeof OverviewBasisSchema>

/** Resultado de un período. Las diferencias de cambio, los reajustes de UF y los redondeos no son ingresos ni gastos. */
export const PeriodResultSchema = z.strictObject({
  from: CalendarDateSchema,
  to: CalendarDateSchema,
  /** Ingresos y gastos ordinarios, sin diferencias de cambio. */
  income: MeasuredAggregateMoneySchema,
  expense: MeasuredAggregateMoneySchema,
  /** Ingresos menos gastos ordinarios. No incluye diferencias de cambio, reajustes ni redondeos. */
  result: MeasuredAggregateMoneySchema,
  /** Ganancia menos pérdida de cambio realizada en el período. */
  fxRealized: MeasuredAggregateMoneySchema,
  /** Reajuste económico realizado de los saldos en UF. */
  ufRealized: MeasuredAggregateMoneySchema,
  /** Ajustes de redondeo de pagos en UF. Puede mostrarse junto a `ufRealized`, siempre con su desglose. */
  ufRounding: MeasuredAggregateMoneySchema,
})
export type PeriodResult = z.infer<typeof PeriodResultSchema>

export const TrendQuerySchema = z.strictObject({ months: z.number().int().min(1).max(24) })
export type TrendQuery = z.infer<typeof TrendQuerySchema>

/**
 * Totales de los últimos `months` meses, en una sola instantánea y del más antiguo al actual, que termina hoy. Empieza como
 * máximo en el mes de la primera apertura: antes no hay datos, y mostrarlos en cero sería afirmar algo que no se sabe. Sin
 * cuentas viene vacío.
 */
export const TrendBasisSchema = z.strictObject({
  bookUnit: z.enum(UNIT_CODES),
  months: z.array(PeriodTotalsSchema).max(24),
})
export type TrendBasis = z.infer<typeof TrendBasisSchema>

/** De dónde sale la diferencia sin realizar de una cuenta en otra unidad. Importes naturales: en un pasivo, deuda positiva. */
export const AccountValuationSchema = z.strictObject({
  accountId: AccountIdSchema,
  unit: z.enum(UNIT_CODES),
  balance: MeasuredMoneySchema,
  /** Lo que costó el saldo, a las tasas de cada movimiento. */
  cost: MeasuredMoneySchema,
  /** Lo que vale a `Overview.today`. */
  value: MeasuredMoneySchema,
  /** Efecto en el patrimonio: positivo es ganancia, también en una deuda. */
  unrealized: MeasuredMoneySchema,
  quote: AppliedQuoteSchema.nullable(),
})
export type AccountValuation = z.infer<typeof AccountValuationSchema>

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
    /** Activos menos pasivos. */
    netWorth: MeasuredAggregateMoneySchema,
    /** Por clase de cuenta: una cuenta corriente sobregirada resta de los activos. */
    assets: MeasuredAggregateMoneySchema,
    /** Lo que se debe, en positivo. */
    liabilities: MeasuredAggregateMoneySchema,
    /** Valorización a hoy menos costo contable de los saldos en otra unidad. Ya está incluida en `netWorth`. */
    fxUnrealized: MeasuredAggregateMoneySchema,
    ufUnrealized: MeasuredAggregateMoneySchema,
    /** Cotizaciones usadas para valorizar a `today`, una por unidad. Las de cada hecho del mes están en sus movimientos. */
    quotes: z.array(AppliedQuoteSchema).max(16),
    /** Cuentas en otra unidad. Las de UF suman `ufUnrealized` y las demás, `fxUnrealized`. */
    valuations: z.array(AccountValuationSchema),
    month: PeriodResultSchema,
    reviewCount: z.number().int().min(0),
  })
  .refine((view) => new Set(view.quotes.map(({ quote }) => quote.base)).size === view.quotes.length, {
    message: 'duplicated_quote',
    path: ['quotes'],
  })
  .refine(
    (view) =>
      view.quotes.some(isReference) ||
      ![
        ...[view.liquid, view.reserved, view.committed, view.free],
        ...[view.netWorth, view.assets, view.liabilities, view.fxUnrealized],
      ].some(isReferenced),
    { message: 'reference_quote', path: ['quotes'] },
  )
export type Overview = z.infer<typeof OverviewSchema>
