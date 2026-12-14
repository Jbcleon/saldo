import { z } from 'zod'
import { AccountIdSchema, CalendarDateSchema, LabelSchema } from './primitives'
import { UNIT_CODES } from './units'
import { MeasuredAggregateMoneySchema, MeasuredMoneySchema } from './views'

/** Horizontes de la especificación, más el mes siguiente. */
export const HORIZONS = [1, 3, 6, 12, 24] as const
export const HorizonSchema = z.literal(HORIZONS)
export type Horizon = z.infer<typeof HorizonSchema>
/** Decidido por el Product Owner para el dinero comprometido y el libre. */
export const DEFAULT_HORIZON: Horizon = 1

/**
 * Un pago que ya se debe, ubicado en la fecha en que vence. No es un gasto nuevo: la compra se registró cuando ocurrió.
 *
 * - `statement`: lo impago del último estado de cuenta.
 * - `next_statement`: lo que entraría en el próximo, con lo registrado hasta hoy.
 * - `installments`: cuotas de estados de cuenta posteriores.
 * - `undated`: deuda de la que no se sabe cuándo vence.
 */
export const CommitmentSchema = z.strictObject({
  accountId: AccountIdSchema,
  accountName: LabelSchema,
  kind: z.enum(['statement', 'next_statement', 'installments', 'undated']),
  /** `null` si no se conoce. Nunca se supone una. */
  dueOn: CalendarDateSchema.nullable(),
  overdue: z.boolean(),
  unit: z.enum(UNIT_CODES),
  amount: MeasuredMoneySchema,
})
export type Commitment = z.infer<typeof CommitmentSchema>

const totals = z.array(z.strictObject({ unit: z.enum(UNIT_CODES), amount: MeasuredAggregateMoneySchema }))

/**
 * Compromisos conocidos. Solo reúne tarjetas: las recurrencias y los calendarios de créditos todavía no existen, así que no
 * alcanza para calcular el dinero libre.
 */
export const CommitmentsSchema = z.strictObject({
  today: CalendarDateSchema,
  until: CalendarDateSchema,
  /** Vencidos y con vencimiento hasta `until`, por fecha. */
  items: z.array(CommitmentSchema),
  /** Sin fecha conocida. No están en `items` ni se suman. */
  undated: z.array(CommitmentSchema),
  /**
   * Suma de `items` por unidad: no se convierte, porque la tasa futura no se conoce. Si en esa unidad hay algo sin fecha o
   * sin calendario, es una estimación; si no hay nada más, es desconocida.
   */
  totals,
  /** La misma suma por mes de vencimiento, solo los meses con pagos. `from` es el primer día. */
  months: z.array(z.strictObject({ from: CalendarDateSchema, totals })),
  /** Créditos con deuda cuyo calendario de pago no se conoce. Tampoco están en los totales. */
  unscheduled: z.array(z.strictObject({ accountId: AccountIdSchema, accountName: LabelSchema })),
})
export type Commitments = z.infer<typeof CommitmentsSchema>
