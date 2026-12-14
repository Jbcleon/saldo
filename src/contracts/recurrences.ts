import { z } from 'zod'
import { IdempotencyKeySchema } from './commands'
import { PositiveMoneySchema } from './money'
import { AccountIdSchema, CalendarDateSchema, CategoryIdSchema, EntryIdSchema, LabelSchema } from './primitives'
import { UNIT_CODES } from './units'

/**
 * Ingresos y gastos que se repiten. Son expectativas: no generan asientos ni cambian saldos. El movimiento real se registra
 * como siempre y después se vincula con la ocurrencia que cumple.
 */

/** Se cuenta desde `startsOn`. Un día que no existe en el mes es el último; nunca se suman 30 días. */
export const FrequencySchema = z.discriminatedUnion('period', [
  /** El día de la semana es el de `startsOn`. */
  z.strictObject({ period: z.literal('week'), every: z.number().int().min(1).max(52) }),
  /** Trimestral es cada 3; anual, cada 12. `day` conserva el día pactado aunque empiece en un mes corto. */
  z.strictObject({
    period: z.literal('month'),
    every: z.number().int().min(1).max(60),
    day: z.number().int().min(1).max(31),
  }),
])
export type Frequency = z.infer<typeof FrequencySchema>

export const ExpectedAmountSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('fixed'), amount: PositiveMoneySchema }),
  /** `estimate: null` si no hay una base para estimarlo: la obligación existe y su importe es desconocido, no cero. */
  z.strictObject({ kind: z.literal('variable'), estimate: PositiveMoneySchema.nullable() }),
])
export type ExpectedAmount = z.infer<typeof ExpectedAmountSchema>

const terms = {
  /** Las transferencias entre cuentas propias no son ingresos ni gastos: un ahorro periódico es una meta. */
  kind: z.enum(['income', 'expense']),
  description: LabelSchema,
  /**
   * Cuenta donde entra o de donde sale. Si es una tarjeta de crédito, la ocurrencia no es una salida de dinero en su fecha:
   * se paga con el estado de cuenta que la incluya, y contarla en ambos la duplicaría.
   */
  accountId: AccountIdSchema,
  categoryId: CategoryIdSchema.nullable(),
  /** Moneda del cobro, que puede no ser la de la cuenta: un arriendo en UF se paga en pesos. */
  unit: z.enum(UNIT_CODES),
  expected: ExpectedAmountSchema,
  frequency: FrequencySchema,
  /**
   * Días de diferencia con que un movimiento se propone como candidato. Nunca se vincula solo: una coincidencia de importe y
   * fecha no identifica un cobro.
   */
  toleranceDays: z.number().int().min(0).max(15),
  /** Desde cuándo rigen estas condiciones. La primera ocurrencia es la primera fecha que corresponda desde este día. */
  startsOn: CalendarDateSchema,
}
const amountOf = (expected: ExpectedAmount) => (expected.kind === 'fixed' ? expected.amount : expected.estimate)
const sameUnit = ({ unit, expected }: { unit: string; expected: ExpectedAmount }) =>
  (amountOf(expected)?.unit ?? unit) === unit
const UNIT_MISMATCH = { message: 'unit_mismatch', path: ['expected'] }

export const RecurrenceTermsSchema = z.strictObject(terms).refine(sameUnit, UNIT_MISMATCH)
export type RecurrenceTerms = z.infer<typeof RecurrenceTermsSchema>

/**
 * Crea una recurrencia, o cambia una desde `startsOn`: lo anterior conserva sus condiciones. Entre dos versiones de la misma
 * fecha rige la última. `kind` y `unit` no cambian: sería otra recurrencia.
 *
 * Falla con `not_found` si la recurrencia, la cuenta o la categoría no existen; con `account_closed` si la cuenta está
 * cerrada; y con `invalid_input` si es un ingreso en una tarjeta, si cambia `kind` o `unit`, si la recurrencia ya terminó antes de `startsOn` o si la
 * categoría está archivada.
 */
export const SaveRecurrenceRequestSchema = z
  .strictObject({ idempotency: IdempotencyKeySchema, recurrenceId: z.uuid().nullable(), ...terms })
  .refine(sameUnit, UNIT_MISMATCH)
export type SaveRecurrenceRequest = z.infer<typeof SaveRecurrenceRequestSchema>

/**
 * Último día en que puede haber una ocurrencia; `null` la deja otra vez sin término. Cancelar solo afecta lo que viene: las
 * ocurrencias anteriores y sus vínculos se conservan.
 */
export const EndRecurrenceRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  recurrenceId: z.uuid(),
  endsOn: CalendarDateSchema.nullable(),
})
export type EndRecurrenceRequest = z.infer<typeof EndRecurrenceRequestSchema>

const settled = z.strictObject({ state: z.literal('settled'), entryId: EntryIdSchema })
const skipped = z.strictObject({ state: z.literal('skipped'), note: LabelSchema.nullable() })
/**
 * La persona confirmó cuándo y por cuánto será, y todavía no se paga. Cambia solo esta ocurrencia, que sigue identificada por
 * su fecha prevista. Si `date` pasa sin un pago vinculado, vuelve a quedar por revisar.
 */
const confirmed = z.strictObject({
  state: z.literal('confirmed'),
  date: CalendarDateSchema,
  /** En la unidad de la recurrencia. */
  amount: PositiveMoneySchema,
})

/** `pending` deshace una resolución anterior. */
export const OccurrenceResolutionSchema = z.discriminatedUnion('state', [
  settled,
  confirmed,
  skipped,
  z.strictObject({ state: z.literal('pending') }),
])
export type OccurrenceResolution = z.infer<typeof OccurrenceResolutionSchema>

/**
 * Indica qué pasó con una ocurrencia. Rige la última y se conserva el historial. Falla con `not_found` si el asiento no
 * existe, con `already_reversed` si se revirtió y con `invalid_input` si `expectedOn` no es una fecha de la recurrencia, si
 * el asiento no es de su `kind` o si ya cumple otra ocurrencia; y con `unit_mismatch` si el importe confirmado está en otra
 * unidad. Revertir después el asiento la deja pendiente.
 */
export const ResolveOccurrenceRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  recurrenceId: z.uuid(),
  /** Fecha prevista, que identifica la ocurrencia. */
  expectedOn: CalendarDateSchema,
  resolution: OccurrenceResolutionSchema,
})
export type ResolveOccurrenceRequest = z.infer<typeof ResolveOccurrenceRequestSchema>

/** Las ocurrencias no se guardan: el dominio las calcula siempre igual a partir de las condiciones. */
export const RecurrenceSchema = z.strictObject({
  id: z.uuid(),
  /** Condiciones vigentes en algún momento, por `startsOn` creciente y sin fechas repetidas. */
  versions: z
    .array(RecurrenceTermsSchema)
    .min(1)
    .refine((all) => all.every((item, i) => i === 0 || (all[i - 1]?.startsOn ?? '') < item.startsOn), {
      message: 'unordered',
    }),
  endsOn: CalendarDateSchema.nullable(),
  /** Solo las que tienen una resolución vigente; una ocurrencia que no está aquí sigue pendiente. */
  resolved: z.array(
    z.strictObject({
      expectedOn: CalendarDateSchema,
      resolution: z.discriminatedUnion('state', [settled, confirmed, skipped]),
    }),
  ),
})
export type Recurrence = z.infer<typeof RecurrenceSchema>

const outcome = z.enum(['created', 'replayed'])
export const SavedRecurrenceSchema = z.strictObject({ outcome, recurrenceId: z.uuid() })
export type SavedRecurrence = z.infer<typeof SavedRecurrenceSchema>

export const RECURRENCE_RPC = {
  save_recurrence: { request: SaveRecurrenceRequestSchema, response: SavedRecurrenceSchema },
  end_recurrence: { request: EndRecurrenceRequestSchema, response: SavedRecurrenceSchema },
  resolve_occurrence: { request: ResolveOccurrenceRequestSchema, response: SavedRecurrenceSchema },
} as const
