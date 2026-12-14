import { z } from 'zod'
import { IdempotencyKeySchema } from './commands'
import { AccountPositionSchema } from './ledger'
import { MoneySchema, PositiveMoneySchema } from './money'
import { AccountIdSchema, CalendarDateSchema, EntryIdSchema, LabelSchema } from './primitives'
import { MeasuredMoneySchema } from './views'

/**
 * Tarjetas de crédito. Nada de esto genera asientos: la compra y el pago ya están en el ledger. Aquí se guarda lo que
 * informa el emisor (cupo, fechas, estados de cuenta) y en cuántas cuotas se cobra una compra.
 *
 * Todos los importes están en la unidad de la cuenta y son magnitudes: una deuda es positiva.
 */

const DaySchema = z.number().int().min(1).max(31)
const CountSchema = z.number().int().min(1).max(60)
const NonNegativeMoneySchema = MoneySchema.refine((money) => !money.minor.startsWith('-'), {
  message: 'must_not_be_negative',
  path: ['minor'],
})

/** Un dato que no se conoce es `null`. Un día que no existe en el mes es el último del mes. */
const terms = {
  /** Cupo total. No es dinero propio. */
  creditLimit: NonNegativeMoneySchema.nullable(),
  closingDay: DaySchema.nullable(),
  /** El vencimiento es la primera fecha con este día después del cierre. */
  dueDay: DaySchema.nullable(),
}
export const CardTermsSchema = z.strictObject({ effectiveFrom: CalendarDateSchema, ...terms })
export type CardTerms = z.infer<typeof CardTermsSchema>

/**
 * Agrega una versión de las condiciones; las anteriores quedan como historial. Rige la de mayor `effectiveFrom` que ya
 * llegó y, entre dos de la misma fecha, la última registrada. Falla con `invalid_input` si la cuenta no es una tarjeta de
 * crédito, con `unit_mismatch` si el cupo está en otra unidad y con `account_closed` si está cerrada.
 */
export const SetCardTermsRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  accountId: AccountIdSchema,
  ...CardTermsSchema.shape,
})
export type SetCardTermsRequest = z.infer<typeof SetCardTermsRequestSchema>

/** Lo que informó el emisor. Es evidencia de una obligación, no una compra nueva. */
const statement = {
  closingOn: CalendarDateSchema,
  dueOn: CalendarDateSchema,
  /** Total facturado, incluido lo que quedó impago de estados anteriores. */
  total: NonNegativeMoneySchema,
  /** Pago mínimo. Es información, no una recomendación. */
  minimum: NonNegativeMoneySchema.nullable(),
}
export const StatementSchema = z.strictObject({ id: z.uuid(), ...statement })
export type Statement = z.infer<typeof StatementSchema>

/**
 * Registra un estado de cuenta. Otro con la misma fecha de cierre lo corrige: rige el último y el original se conserva.
 * Falla con `invalid_input` si la cuenta no es una tarjeta y con `unit_mismatch` si un importe está en otra unidad.
 */
export const RecordStatementRequestSchema = z
  .strictObject({ idempotency: IdempotencyKeySchema, accountId: AccountIdSchema, ...statement })
  .refine((s) => s.dueOn > s.closingOn, { message: 'due_before_closing', path: ['dueOn'] })
  .refine(
    (s) => s.minimum === null || (s.minimum.unit === s.total.unit && BigInt(s.minimum.minor) <= BigInt(s.total.minor)),
    {
      message: 'minimum',
      path: ['minimum'],
    },
  )
export type RecordStatementRequest = z.infer<typeof RecordStatementRequestSchema>

/**
 * En cuántas cuotas se cobra una compra ya registrada. Reemplaza el plan vigente de ese asiento, que se conserva; una sola
 * cuota equivale a no tener plan. Falla con `invalid_input` si el asiento no es un gasto de una tarjeta de crédito o si
 * `firstClosingOn` es anterior a su contabilización, y con `already_reversed` si se revirtió.
 *
 * `interest` solo admite `none`, declarado por la persona: las cuotas con interés todavía no están disponibles.
 */
export const SetInstallmentPlanRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  entryId: EntryIdSchema,
  count: CountSchema,
  interest: z.literal('none'),
  /** Cierre del estado de cuenta que incluye la primera cuota. */
  firstClosingOn: CalendarDateSchema,
})
export type SetInstallmentPlanRequest = z.infer<typeof SetInstallmentPlanRequestSchema>

/**
 * Un pago contabilizado el mismo día del cierre. El emisor pudo cerrar antes o después de recibirlo, y la fecha no permite
 * saberlo: lo dice la persona, mirando su estado de cuenta. `answer: null` mientras no responda.
 */
export const ClosingPaymentSchema = z.strictObject({
  entryId: EntryIdSchema,
  amount: PositiveMoneySchema,
  /** `included`: el total facturado ya lo había descontado. `excluded`: todavía no, así que paga ese estado de cuenta. */
  answer: z.enum(['included', 'excluded']).nullable(),
})
export type ClosingPayment = z.infer<typeof ClosingPaymentSchema>

/**
 * Indica si el estado de cuenta que cerró el día de un pago ya lo incluía; `null` retira la respuesta. Rige la última y se
 * conserva el historial. No cambia el asiento ni la deuda.
 *
 * La respuesta vale para el total que el estado de cuenta tenía al darla. Si una corrección cambia ese total, `card_basis`
 * vuelve a informar `answer: null` y se pregunta otra vez; corregir solo el vencimiento o el mínimo no la borra.
 *
 * Falla con `not_found` si el asiento no existe, con
 * `already_reversed` si se revirtió y con `invalid_input` si no es un pago a una tarjeta contabilizado el día del cierre de
 * uno de sus estados de cuenta.
 */
export const AnswerClosingPaymentRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  entryId: EntryIdSchema,
  answer: ClosingPaymentSchema.shape.answer,
})
export type AnswerClosingPaymentRequest = z.infer<typeof AnswerClosingPaymentRequestSchema>

/** Una compra en cuotas, tal como se guardó. Las cuotas no se guardan: el dominio las calcula siempre igual. */
export const PlannedPurchaseSchema = z.strictObject({
  entryId: EntryIdSchema,
  description: LabelSchema,
  occurredOn: CalendarDateSchema,
  postedOn: CalendarDateSchema,
  /** Importe de la compra en la unidad de la tarjeta. */
  amount: MoneySchema,
  /** Si tiene devoluciones vigentes. El emisor decide cómo afectan a las cuotas, así que quedan por confirmar. */
  refunded: z.boolean(),
  count: CountSchema,
  firstClosingOn: CalendarDateSchema,
})
export type PlannedPurchase = z.infer<typeof PlannedPurchaseSchema>

/** Lo que la aplicación necesita de una tarjeta, leído en una sola instantánea. */
export const CardBasisSchema = z.strictObject({
  today: CalendarDateSchema,
  account: AccountPositionSchema,
  name: LabelSchema,
  institution: LabelSchema.nullable(),
  /** Condiciones que rigen hoy; `null` si nunca se registraron. */
  terms: CardTermsSchema.nullable(),
  /** El de cierre más reciente, en su última versión. */
  statement: StatementSchema.nullable(),
  /**
   * Movimientos respecto del cierre de `statement`, por fecha de contabilización. `null` si no hay estado de cuenta.
   * Los pagos son los `debt_payment` a esta tarjeta que no se revirtieron.
   */
  sinceClosing: z
    .strictObject({
      /** Cantidad con signo contable de los asientos contabilizados hasta el cierre, inclusive. */
      quantityAtClosing: MoneySchema,
      /** Pagos contabilizados después del cierre. */
      payments: NonNegativeMoneySchema,
      /** Pagos contabilizados el día del cierre. Ya están en `quantityAtClosing` y no en `payments`. */
      onClosing: z.array(ClosingPaymentSchema),
    })
    .nullable(),
  /** Planes vigentes de más de una cuota, de compras no revertidas. Los ya terminados se pueden omitir. */
  plans: z.array(PlannedPurchaseSchema),
})
export type CardBasis = z.infer<typeof CardBasisSchema>

export const InstallmentSchema = z.strictObject({
  entryId: EntryIdSchema,
  description: LabelSchema,
  number: CountSchema,
  count: CountSchema,
  amount: MoneySchema,
})
export type Installment = z.infer<typeof InstallmentSchema>

export const STATEMENT_STATES = ['unpaid', 'partially_paid', 'paid', 'overdue'] as const

/**
 * Situación de una tarjeta. `billed`, `next` y `future` reparten la deuda por cuándo se cobra. Mientras falte un dato del
 * emisor, la parte que depende de él es `unknown`.
 */
export const CardSummarySchema = z.strictObject({
  accountId: AccountIdSchema,
  name: LabelSchema,
  institution: LabelSchema.nullable(),
  status: z.enum(['open', 'closed']),
  terms: CardTermsSchema.nullable(),
  debt: MeasuredMoneySchema,
  /** Cupo menos deuda: una estimación, porque solo el emisor conoce el cupo utilizado. */
  available: MeasuredMoneySchema,
  statement: z
    .strictObject({
      ...StatementSchema.shape,
      state: z.enum(STATEMENT_STATES),
      paid: MoneySchema,
      outstanding: MoneySchema,
      /** Facturado menos lo que el ledger tenía por facturar a ese cierre. Distinto de cero, hay algo por conciliar. */
      difference: MeasuredMoneySchema,
      /** Pagos del día del cierre. Si falta una respuesta, se supone que el estado de cuenta ya los incluía. */
      onClosing: z.array(ClosingPaymentSchema),
    })
    .nullable(),
  /** Próximo cierre sin estado de cuenta registrado. Si ya pasó, falta registrarlo. */
  nextClosingOn: CalendarDateSchema.nullable(),
  nextDueOn: CalendarDateSchema.nullable(),
  /** Lo facturado y pendiente de pago. */
  billed: MeasuredMoneySchema,
  /** Lo que entraría en el próximo estado de cuenta con lo registrado hasta hoy. */
  next: MeasuredMoneySchema,
  /** Cuotas que se facturan después del próximo cierre. */
  future: MeasuredMoneySchema,
  /** Cuotas por cierre, desde el próximo. No incluye otras compras. */
  upcoming: z.array(
    z.strictObject({
      closingOn: CalendarDateSchema,
      dueOn: CalendarDateSchema.nullable(),
      total: MoneySchema,
      installments: z.array(InstallmentSchema).min(1),
    }),
  ),
})
export type CardSummary = z.infer<typeof CardSummarySchema>

const outcome = z.enum(['created', 'replayed'])
export const SavedCardTermsSchema = z.strictObject({ outcome, accountId: AccountIdSchema })
export type SavedCardTerms = z.infer<typeof SavedCardTermsSchema>
export const RecordedStatementSchema = z.strictObject({ outcome, statementId: z.uuid() })
export type RecordedStatement = z.infer<typeof RecordedStatementSchema>
export const SavedInstallmentPlanSchema = z.strictObject({ outcome, entryId: EntryIdSchema })
export type SavedInstallmentPlan = z.infer<typeof SavedInstallmentPlanSchema>
export const AnsweredClosingPaymentSchema = z.strictObject({ outcome, entryId: EntryIdSchema })
export type AnsweredClosingPayment = z.infer<typeof AnsweredClosingPaymentSchema>

/** Comandos idempotentes, con la misma clave y la misma regla de conflicto que los del ledger. La huella no incluye la clave. */
export const CARD_RPC = {
  set_card_terms: { request: SetCardTermsRequestSchema, response: SavedCardTermsSchema },
  record_statement: { request: RecordStatementRequestSchema, response: RecordedStatementSchema },
  set_installment_plan: { request: SetInstallmentPlanRequestSchema, response: SavedInstallmentPlanSchema },
  answer_closing_payment: { request: AnswerClosingPaymentRequestSchema, response: AnsweredClosingPaymentSchema },
} as const

/** `accountId: null` lee todas las tarjetas. Una cuenta que no es tarjeta o es de otro propietario falla con `not_found`. */
export const CardBasisQuerySchema = z.strictObject({ accountId: AccountIdSchema.nullable() })
export type CardBasisQuery = z.infer<typeof CardBasisQuerySchema>
