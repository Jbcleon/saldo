import { z } from 'zod'
import { CardBasisSchema } from './cards'
import { IdempotencyKeySchema } from './commands'
import { HorizonSchema } from './commitments'
import { GoalCoversSchema, GoalSchema } from './goals'
import { LoanInstallmentSchema, LoanScheduleSchema } from './loans'
import { PositiveMoneySchema } from './money'
import { AccountIdSchema, CalendarDateSchema, LabelSchema } from './primitives'
import { RecurrenceSchema } from './recurrences'
import { MeasuredAggregateMoneySchema, MeasuredMoneySchema, OverviewBasisSchema } from './views'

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
  /** Sin las archivadas. */
  goals: z.array(GoalSchema),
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
 * - Lo que está en otra unidad se valoriza a la tasa de hoy y queda estimado. Si falta un dato también, y los motivos lo
 *   dicen; nunca se completa con cero.
 */
export const PlannedPaymentSchema = z.strictObject({
  kind: z.enum(['card', 'recurrence', 'loan']),
  accountId: AccountIdSchema,
  /** Solo en una recurrencia. Las demás se nombran con su cuenta. */
  description: LabelSchema.nullable(),
  /** Cuándo sale el dinero. En una recurrencia con tarjeta, el vencimiento del estado de cuenta que la incluiría. */
  dueOn: CalendarDateSchema,
  /** En su unidad original. */
  amount: MeasuredMoneySchema,
  /** En la unidad de contabilización, a la tasa de hoy. */
  bookAmount: MeasuredMoneySchema,
})
export type PlannedPayment = z.infer<typeof PlannedPaymentSchema>

export const UnconfirmedSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('recurrence'), recurrenceId: z.uuid(), expectedOn: CalendarDateSchema }),
  z.strictObject({
    kind: z.literal('loan'),
    accountId: AccountIdSchema,
    number: z.number().int().min(1),
    expectedOn: CalendarDateSchema,
  }),
])
export type Unconfirmed = z.infer<typeof UnconfirmedSchema>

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
    /** Lo que compone `committed`, por fecha. */
    payments: z.array(PlannedPaymentSchema),
    /** Fechas pasadas sin resolver, de la más antigua a la más reciente. */
    unconfirmed: z.array(UnconfirmedSchema),
    /** Cuentas cuyas reservas superan su saldo. */
    overReserved: z.array(AccountIdSchema),
    /** Créditos con deuda y sin cuotas pendientes informadas: lo que vence no está en `committed`. */
    unscheduled: z.array(AccountIdSchema),
  })
  .refine((view) => view.today <= view.until, { message: 'period', path: ['until'] })
export type Availability = z.infer<typeof AvailabilitySchema>

/** Avance de una meta. Lo calcula la aplicación. */
export const GoalProgressSchema = z.strictObject({
  goalId: z.uuid(),
  name: LabelSchema,
  target: PositiveMoneySchema.nullable(),
  targetOn: CalendarDateSchema.nullable(),
  covers: GoalCoversSchema.nullable(),
  /** En la unidad del objetivo si todas las reservas la comparten; si no, en la de contabilización, a la tasa de hoy. */
  reserved: MeasuredAggregateMoneySchema,
  /** Lo que falta, nunca negativo. `null` sin objetivo. */
  remaining: MeasuredAggregateMoneySchema.nullable(),
  /** Aporte mensual con que se llega a la fecha, redondeado hacia arriba. `null` si falta el objetivo o la fecha, o si ya pasó. */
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
})
export type LoanSummary = z.infer<typeof LoanSummarySchema>
