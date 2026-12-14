import { z } from 'zod'
import { IdempotencyKeySchema } from './commands'
import { MoneySchema, PositiveMoneySchema } from './money'
import { AccountIdSchema, CalendarDateSchema, LabelSchema } from './primitives'

/**
 * Metas y reservas. Reservar es apartar, no mover: no genera asientos, no cambia saldos y no es un gasto. Transferir a una
 * cuenta propia tampoco lo es, y por sí solo no aumenta una reserva.
 */

/**
 * Obligación que la meta va a pagar. Permite no descontar dos veces el mismo dinero: lo comprometido solo resta en lo que
 * exceda a la reserva.
 */
export const GoalCoversSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('recurrence'), recurrenceId: z.uuid() }),
  /** Una tarjeta o un crédito. */
  z.strictObject({ kind: z.literal('debt'), accountId: AccountIdSchema }),
])
export type GoalCovers = z.infer<typeof GoalCoversSchema>

const goal = {
  name: LabelSchema,
  /** `null` si solo se quiere apartar dinero, sin un importe final. */
  target: PositiveMoneySchema.nullable(),
  targetOn: CalendarDateSchema.nullable(),
  covers: GoalCoversSchema.nullable(),
}

/**
 * `completed`: la persona la dio por cumplida, aunque no haya alcanzado su objetivo. `cancelled`: dejó de perseguirla. Saldo
 * nunca cambia el estado por su cuenta, ni al llegar al objetivo ni al pasar la fecha.
 */
export const GoalStatusSchema = z.enum(['active', 'completed', 'cancelled'])
export type GoalStatus = z.infer<typeof GoalStatusSchema>

/**
 * Crea una meta activa o reemplaza los datos de una que lo está, sin tocar sus reservas. Falla con `duplicated_name` si otra
 * meta activa tiene ese nombre, con `not_found` si no existe la meta o lo que cubre y con `invalid_input` si la meta está
 * completada o cancelada: primero se reactiva.
 */
export const SaveGoalRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  goalId: z.uuid().nullable(),
  ...goal,
})
export type SaveGoalRequest = z.infer<typeof SaveGoalRequestSchema>

/**
 * Completa, cancela o reactiva una meta. Completarla o cancelarla libera todas sus reservas en la misma operación: el dinero
 * sigue en sus cuentas, no se registra ningún gasto y queda el historial. Reactivarla no recupera las reservas. Repetir el
 * estado vigente no cambia nada. Falla con `not_found` si no existe y con `duplicated_name` si al reactivarla otra meta
 * activa tiene su nombre.
 */
export const SetGoalStatusRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  goalId: z.uuid(),
  status: GoalStatusSchema,
})
export type SetGoalStatusRequest = z.infer<typeof SetGoalStatusRequestSchema>

/**
 * Fija cuánto de una cuenta queda apartado para una meta; cero lo libera. Es el total vigente, no un aporte: repetirlo no
 * suma. Se conserva el historial.
 *
 * Falla con `invalid_input` si la cuenta no es de disponibilidad inmediata ni de inversión, si la meta no está activa o si,
 * al aumentar, las reservas de la cuenta superan su saldo; con `unit_mismatch` si está en otra unidad; con `balance_unknown`
 * si no se conoce su saldo; y con `account_closed` si está cerrada. Reducir una reserva siempre se permite.
 */
export const SetReserveRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  goalId: z.uuid(),
  accountId: AccountIdSchema,
  amount: MoneySchema.refine((money) => !money.minor.startsWith('-'), {
    message: 'must_not_be_negative',
    path: ['minor'],
  }),
})
export type SetReserveRequest = z.infer<typeof SetReserveRequestSchema>

export const GoalSchema = z
  .strictObject({
    id: z.uuid(),
    ...goal,
    status: GoalStatusSchema,
    /** Cuándo se completó o se canceló, en America/Santiago; `null` si está activa. */
    closedOn: CalendarDateSchema.nullable(),
    /**
     * Reservas vigentes, en la unidad de cada cuenta. Un gasto posterior puede dejarlas por sobre el saldo: no se reducen
     * solas, porque elegir cuál baja le corresponde a la persona.
     */
    reserves: z.array(z.strictObject({ accountId: AccountIdSchema, amount: PositiveMoneySchema })),
  })
  .refine((g) => new Set(g.reserves.map(({ accountId }) => accountId)).size === g.reserves.length, {
    message: 'duplicated_account',
    path: ['reserves'],
  })
  .refine((g) => (g.status === 'active') === (g.closedOn === null), { message: 'status', path: ['closedOn'] })
  .refine((g) => g.status === 'active' || g.reserves.length === 0, { message: 'not_active', path: ['reserves'] })
export type Goal = z.infer<typeof GoalSchema>

export const SavedGoalSchema = z.strictObject({ outcome: z.enum(['created', 'replayed']), goalId: z.uuid() })
export type SavedGoal = z.infer<typeof SavedGoalSchema>

export const GOAL_RPC = {
  save_goal: { request: SaveGoalRequestSchema, response: SavedGoalSchema },
  set_goal_status: { request: SetGoalStatusRequestSchema, response: SavedGoalSchema },
  set_reserve: { request: SetReserveRequestSchema, response: SavedGoalSchema },
} as const
