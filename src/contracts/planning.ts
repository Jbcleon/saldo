import { z } from 'zod'
import { CardBasisSchema } from './cards'
import { GoalSchema } from './goals'
import { LoanScheduleSchema } from './loans'
import { AccountIdSchema, CalendarDateSchema, LabelSchema } from './primitives'
import { RecurrenceSchema } from './recurrences'
import { MeasuredAggregateMoneySchema, MeasuredMoneySchema, OverviewBasisSchema } from './views'

/**
 * Todo lo que se necesita para calcular lo reservado, lo comprometido y lo libre, en una sola instantánea: con lecturas
 * separadas, un pago registrado entre ambas se contaría dos veces o ninguna. RPC `planning_basis`, sin argumentos.
 */
export const PlanningBasisSchema = z.strictObject({
  overview: OverviewBasisSchema,
  cards: z.array(CardBasisSchema),
  /** Sin las que terminaron y no tienen ocurrencias pendientes. */
  recurrences: z.array(RecurrenceSchema),
  loans: z.array(LoanScheduleSchema),
  /** Sin las archivadas. */
  goals: z.array(GoalSchema),
})
export type PlanningBasis = z.infer<typeof PlanningBasisSchema>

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
