import { z } from 'zod'
import { CardBasisSchema } from './cards'
import { GoalSchema } from './goals'
import { LoanScheduleSchema } from './loans'
import { AccountIdSchema, CalendarDateSchema } from './primitives'
import { RecurrenceSchema } from './recurrences'
import { MeasuredAggregateMoneySchema, OverviewBasisSchema } from './views'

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
 * - `committed` incluye lo vencido y lo que vence hasta `until`. Un gasto recurrente con tarjeta entra por su estado de
 *   cuenta, no por su fecha.
 * - Los ingresos esperados no aumentan lo libre: todavía no existen.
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
    /** Cuentas cuyas reservas superan su saldo. */
    overReserved: z.array(AccountIdSchema),
    /** Créditos con deuda y sin calendario: lo que vence no está en `committed`. */
    unscheduled: z.array(AccountIdSchema),
  })
  .refine((view) => view.today <= view.until, { message: 'period', path: ['until'] })
export type Availability = z.infer<typeof AvailabilitySchema>
