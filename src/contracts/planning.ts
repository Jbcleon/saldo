import { z } from 'zod'
import { CardBasisSchema } from './cards'
import { IdempotencyKeySchema } from './commands'
import { HorizonSchema } from './commitments'
import { GoalCoversSchema, GoalSchema, GoalStatusSchema } from './goals'
import { LoanInstallmentSchema, LoanScheduleSchema } from './loans'
import { PositiveMoneySchema } from './money'
import { AccountIdSchema, CalendarDateSchema, CategoryIdSchema, EntryIdSchema, LabelSchema } from './primitives'
import { RecurrenceSchema } from './recurrences'
import { MeasuredAggregateMoneySchema, MeasuredMoneySchema, OverviewBasisSchema } from './views'

/** Cuántos días hacia atrás, sin contar hoy, se leen los movimientos sin vincular. */
export const UNLINKED_DAYS = 92

/**
 * Movimiento que podría cumplir una ocurrencia o pagar una cuota y que nadie ha vinculado. Mientras siga así, la obligación
 * se cuenta además del movimiento.
 */
export const UnlinkedMovementSchema = z.strictObject({
  entryId: EntryIdSchema,
  kind: z.enum(['income', 'expense', 'debt_payment']),
  /** Donde entró o de donde salió. En un `debt_payment`, la deuda que se pagó. */
  accountId: AccountIdSchema,
  occurredOn: CalendarDateSchema,
  description: LabelSchema,
  /**
   * Lo que entró o salió, en la unidad de la cuenta. En un `debt_payment` es el pago completo (`amountOut`), en la unidad de
   * la cuenta de origen y sin la comisión de la transferencia, porque se compara con el total de la cuota.
   */
  amount: PositiveMoneySchema,
})
export type UnlinkedMovement = z.infer<typeof UnlinkedMovementSchema>

/**
 * Todo lo que se necesita para calcular lo reservado, lo comprometido y lo libre, en una sola instantánea: con lecturas
 * separadas, un pago registrado entre ambas se contaría dos veces o ninguna. RPC `planning_basis`, sin argumentos.
 */
export const PlanningBasisSchema = z.strictObject({
  overview: OverviewBasisSchema,
  /** Horizonte elegido por la persona, en meses; `DEFAULT_HORIZON` si no ha elegido uno. */
  horizon: HorizonSchema,
  cards: z.array(CardBasisSchema),
  /** Sin las que terminaron y no tienen ocurrencias pendientes. */
  recurrences: z.array(RecurrenceSchema),
  loans: z.array(LoanScheduleSchema),
  /** Todas, también las completadas y las canceladas, que ya no apartan dinero. */
  goals: z.array(GoalSchema),
  /**
   * Ingresos, gastos y pagos a créditos de los últimos `UNLINKED_DAYS` días, del más reciente al más antiguo. Sin los
   * revertidos, las reversiones, los pagos de tarjetas ni los que ya cumplen una ocurrencia o pagan una cuota.
   */
  movements: z.array(UnlinkedMovementSchema),
})
export type PlanningBasis = z.infer<typeof PlanningBasisSchema>

/** Cambia el horizonte con que se calcula el dinero libre. Es una preferencia: no modifica ninguna obligación. */
export const SetPlanningHorizonRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  horizon: HorizonSchema,
})
export type SetPlanningHorizonRequest = z.infer<typeof SetPlanningHorizonRequestSchema>

export const SavedPlanningHorizonSchema = z.strictObject({
  outcome: z.enum(['created', 'replayed']),
  horizon: HorizonSchema,
})
export type SavedPlanningHorizon = z.infer<typeof SavedPlanningHorizonSchema>

export const PLANNING_RPC = {
  set_planning_horizon: { request: SetPlanningHorizonRequestSchema, response: SavedPlanningHorizonSchema },
} as const

/** Qué ocurrencia o qué cuota es. `expectedOn` es la fecha prevista, aunque la persona haya confirmado otra. */
export const ObligationRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('recurrence'), recurrenceId: z.uuid(), expectedOn: CalendarDateSchema }),
  z.strictObject({
    kind: z.literal('loan'),
    accountId: AccountIdSchema,
    number: z.number().int().min(1),
    expectedOn: CalendarDateSchema,
  }),
])
export type ObligationRef = z.infer<typeof ObligationRefSchema>

export const PlannedPaymentSchema = z.strictObject({
  kind: z.enum(['card', 'recurrence', 'loan']),
  /** `null` si es de una tarjeta. */
  ref: ObligationRefSchema.nullable(),
  accountId: AccountIdSchema,
  /** Solo en una recurrencia. Las demás se nombran con su cuenta. */
  description: LabelSchema.nullable(),
  /** Cuándo sale el dinero. En una recurrencia con tarjeta, el vencimiento del estado de cuenta que la incluiría. */
  dueOn: CalendarDateSchema,
  /** En su unidad original. */
  amount: MeasuredMoneySchema,
  /** En la unidad de contabilización, a la tasa de hoy. */
  bookAmount: MeasuredMoneySchema,
  /** Parte de `bookAmount` que pagan las reservas. Desconocida si el importe también lo es. */
  covered: MeasuredMoneySchema,
})
export type PlannedPayment = z.infer<typeof PlannedPaymentSchema>

/** Parte de una cifra, en su unidad y en la de contabilización a la tasa de hoy. */
const part = { amount: MeasuredMoneySchema, bookAmount: MeasuredMoneySchema }

/**
 * Dinero libre hasta una fecha, en la unidad de contabilización:
 *
 * libre = líquido − reservado − comprometido que ninguna reserva cubre
 *
 * - `reserved` solo cuenta reservas sobre dinero líquido: apartar una inversión no reduce lo disponible.
 * - `committed` es lo que se debe de las tarjetas y vence hasta `until`, también lo vencido, más las recurrencias y las cuotas
 *   de créditos desde hoy. Un gasto recurrente con tarjeta entra por su estado de cuenta, no por su fecha.
 * - Una recurrencia o una cuota de crédito cuya fecha ya pasó no se suma: puede estar pagada y sin vincular, y entonces el
 *   dinero ya salió. Queda en `unconfirmed` y vuelve estimado el total hasta que la persona diga qué pasó.
 * - Los ingresos esperados no aumentan lo libre: todavía no existen.
 * - Sin una tarjeta o un crédito abiertos ni un gasto recurrente vigente, `committed` es desconocido: no hay con qué
 *   afirmar que es cero.
 * - Una obligación pendiente con un movimiento sin vincular del mismo importe se sigue descontando, porque una coincidencia no
 *   prueba un pago. Queda en `possiblyPaid` y el total, estimado.
 * - Lo que está en otra unidad se valoriza a la tasa de hoy y queda estimado. Si falta un dato también, y los motivos lo
 *   dicen; nunca se completa con cero.
 */
export const AvailabilitySchema = z
  .strictObject({
    today: CalendarDateSchema,
    until: CalendarDateSchema,
    liquid: MeasuredAggregateMoneySchema,
    reserved: MeasuredAggregateMoneySchema,
    committed: MeasuredAggregateMoneySchema,
    /** Parte de `committed` que pagan las reservas de `reserved`: ya se descontó y no se vuelve a restar. */
    covered: MeasuredAggregateMoneySchema,
    free: MeasuredAggregateMoneySchema,
    /** Ingresos recurrentes hasta `until`. Solo información. */
    expectedIncome: MeasuredAggregateMoneySchema,
    /** Lo que compone `liquid`: una por cuenta de disponibilidad inmediata. */
    liquidAccounts: z.array(z.strictObject({ accountId: AccountIdSchema, ...part })),
    /** Lo que compone `reserved`. Una reserva sobre una inversión no está aquí. */
    liquidReserves: z.array(z.strictObject({ goalId: z.uuid(), accountId: AccountIdSchema, ...part })),
    /** Lo que compone `expectedIncome`, por fecha. Los que ya debieron llegar están en `unconfirmed`. */
    incomes: z.array(
      z.strictObject({
        ref: ObligationRefSchema,
        accountId: AccountIdSchema,
        description: LabelSchema,
        date: CalendarDateSchema,
        ...part,
      }),
    ),
    /** Lo que compone `committed`, por fecha. */
    payments: z.array(PlannedPaymentSchema),
    /** Se debe y no se sabe cuándo vence, porque faltan las fechas de la tarjeta. No está en `committed`. */
    undated: z.array(
      z.strictObject({
        accountId: AccountIdSchema,
        /** `null` si es la deuda de la tarjeta y no un cargo que se repite. */
        ref: ObligationRefSchema.nullable(),
        amount: MeasuredMoneySchema,
      }),
    ),
    /** Fechas pasadas sin resolver, de la más antigua a la más reciente. */
    unconfirmed: z.array(ObligationRefSchema),
    /** Pendientes que coinciden con un movimiento sin vincular del mismo importe. */
    possiblyPaid: z.array(ObligationRefSchema),
    /** Cuentas cuyas reservas superan su saldo. */
    overReserved: z.array(AccountIdSchema),
    /** Créditos con deuda y sin cuotas pendientes informadas: lo que vence no está en `committed`. */
    unscheduled: z.array(AccountIdSchema),
  })
  .refine((view) => view.today <= view.until, { message: 'period', path: ['until'] })
export type Availability = z.infer<typeof AvailabilitySchema>

/** Movimiento sin vincular que podría ser el pago. Proponerlo no lo vincula. */
export const CandidateSchema = z.strictObject({
  entryId: EntryIdSchema,
  /** Si el importe es exactamente el esperado, en la misma unidad. */
  exact: z.boolean(),
})
export type Candidate = z.infer<typeof CandidateSchema>

/**
 * Una ocurrencia y su situación:
 *
 * - `expected`: todavía no llega su fecha y rige lo pactado.
 * - `confirmed`: la persona confirmó su fecha y su importe, y falta pagarla.
 * - `review`: su fecha pasó y nadie indicó qué ocurrió.
 * - `paid`: cumplida por `entryId`. Su importe real es el del asiento.
 * - `skipped`: omitida por la persona.
 */
export const OccurrenceViewSchema = z.strictObject({
  recurrenceId: z.uuid(),
  expectedOn: CalendarDateSchema,
  kind: z.enum(['income', 'expense']),
  description: LabelSchema,
  accountId: AccountIdSchema,
  categoryId: CategoryIdSchema.nullable(),
  state: z.enum(['expected', 'confirmed', 'review', 'paid', 'skipped']),
  /** La confirmada, si existe; si no, la prevista. */
  date: CalendarDateSchema,
  /** Lo esperado o lo confirmado, en la unidad de la recurrencia. */
  amount: MeasuredMoneySchema,
  entryId: EntryIdSchema.nullable(),
  note: LabelSchema.nullable(),
  /** Solo mientras falte el pago. Primero los de importe exacto y después los de fecha más cercana. */
  candidates: z.array(CandidateSchema),
})
export type OccurrenceView = z.infer<typeof OccurrenceViewSchema>

/** Avance de una meta. Lo calcula la aplicación. */
export const GoalProgressSchema = z.strictObject({
  goalId: z.uuid(),
  name: LabelSchema,
  target: PositiveMoneySchema.nullable(),
  targetOn: CalendarDateSchema.nullable(),
  covers: GoalCoversSchema.nullable(),
  status: GoalStatusSchema,
  closedOn: CalendarDateSchema.nullable(),
  /** En la unidad del objetivo si todas las reservas la comparten; si no, en la de contabilización, a la tasa de hoy. */
  reserved: MeasuredAggregateMoneySchema,
  /** Lo que falta, nunca negativo. `null` sin objetivo o si la meta no está activa. */
  remaining: MeasuredAggregateMoneySchema.nullable(),
  /** Aporte mensual con que se llega a la fecha, redondeado hacia arriba. `null` si falta el objetivo o la fecha, si ya pasó o si no está activa. */
  monthly: MeasuredAggregateMoneySchema.nullable(),
})
export type GoalProgress = z.infer<typeof GoalProgressSchema>

/** Situación de un crédito según su calendario. Lo que se debe hoy es el saldo de su cuenta, no una suma de cuotas. */
export const LoanSummarySchema = z.strictObject({
  accountId: AccountIdSchema,
  asOf: CalendarDateSchema,
  /** Primera cuota pendiente desde hoy. */
  next: LoanInstallmentSchema.nullable(),
  /** Pendientes cuya fecha ya pasó: pueden estar pagadas y sin vincular. */
  unconfirmed: z.array(LoanInstallmentSchema),
  pending: z.number().int().min(0),
  settled: z.number().int().min(0),
  /** Suma de las cuotas pendientes, con interés y cargos, en la unidad del crédito. */
  remaining: MeasuredAggregateMoneySchema,
  /** Interés y cargos de las cuotas pendientes. Queda incompleto si alguna no trae desglose. */
  cost: MeasuredAggregateMoneySchema,
  /** Pagos a este crédito que podrían corresponder a una cuota pendiente. Solo las que tienen alguno. */
  candidates: z.array(z.strictObject({ number: z.number().int().min(1), movements: z.array(CandidateSchema).min(1) })),
})
export type LoanSummary = z.infer<typeof LoanSummarySchema>
