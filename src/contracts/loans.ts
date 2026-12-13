import { z } from 'zod'
import { IdempotencyKeySchema } from './commands'
import { MoneySchema, PositiveMoneySchema } from './money'
import { AccountIdSchema, CalendarDateSchema, EntryIdSchema } from './primitives'

/**
 * Calendarios de créditos de consumo, hipotecarios y préstamos. Es lo que informó el acreedor: no genera asientos, no
 * calcula intereses y no supone condiciones que no se conocen. Los importes están en la unidad de la cuenta; en UF, su valor
 * en pesos depende de una publicación futura que todavía no existe.
 */

const NonNegativeMoneySchema = MoneySchema.refine((money) => !money.minor.startsWith('-'), {
  message: 'must_not_be_negative',
  path: ['minor'],
})

/** Solo `principal` disminuye la deuda. `fees` reúne las comisiones y los demás cargos que no son interés ni seguro. */
export const LoanBreakdownSchema = z.strictObject({
  principal: NonNegativeMoneySchema,
  interest: NonNegativeMoneySchema,
  fees: NonNegativeMoneySchema,
  insurance: NonNegativeMoneySchema,
})
export type LoanBreakdown = z.infer<typeof LoanBreakdownSchema>

export const LoanInstallmentSchema = z
  .strictObject({
    /** Número del acreedor. Un calendario puede empezar en cualquiera. */
    number: z.number().int().min(1).max(600),
    dueOn: CalendarDateSchema,
    total: PositiveMoneySchema,
    /** `null` si el documento solo trae el total. Nunca se deduce. */
    breakdown: LoanBreakdownSchema.nullable(),
  })
  .refine(
    ({ total, breakdown }) => {
      if (breakdown === null) return true
      const parts = [breakdown.principal, breakdown.interest, breakdown.fees, breakdown.insurance]
      const sum = parts.reduce((all, { minor }) => all + BigInt(minor), 0n)
      return parts.every(({ unit }) => unit === total.unit) && sum === BigInt(total.minor)
    },
    { message: 'breakdown', path: ['breakdown'] },
  )
export type LoanInstallment = z.infer<typeof LoanInstallmentSchema>

const schedule = {
  /** Fecha del documento de donde salió. */
  asOf: CalendarDateSchema,
  source: z.enum(['manual', 'issuer']),
  installments: z
    .array(LoanInstallmentSchema)
    .min(1)
    .max(600)
    .refine(
      (all) =>
        all.every((item, i) => {
          const previous = all[i - 1]
          return previous === undefined || (previous.number < item.number && previous.dueOn < item.dueOn)
        }),
      { message: 'unordered' },
    )
    .refine((all) => new Set(all.map(({ total }) => total.unit)).size <= 1, { message: 'unit_mismatch' }),
}

/**
 * Registra el calendario completo. Reemplaza el vigente, que se conserva; los pagos vinculados siguen a su número de cuota.
 * Falla con `invalid_input` si la cuenta no es un crédito o es una tarjeta, o si falta una cuota ya pagada; con
 * `unit_mismatch` si está en otra unidad; y con `account_closed` si está cerrada.
 */
export const SetLoanScheduleRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  accountId: AccountIdSchema,
  ...schedule,
})
export type SetLoanScheduleRequest = z.infer<typeof SetLoanScheduleRequestSchema>

/**
 * Declara pagada una cuota con los asientos que lo respaldan; una lista vacía la deja otra vez pendiente. Falla con
 * `already_resolved` si ya está pagada con otros asientos: así un segundo pago queda a la vista en vez de reemplazar al
 * primero, y para corregirla primero se deja pendiente. Falla con `not_found` si la cuota o un asiento no existen, con
 * `already_reversed` si alguno se revirtió y con `invalid_input` si alguno no es un `debt_payment` a esta cuenta o ya
 * respalda otra cuota. Revertir después cualquiera de ellos la deja pendiente.
 *
 * No compara importes: un atraso o un pago parcial cambian lo pagado sin cambiar el calendario.
 */
export const SettleLoanInstallmentRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  accountId: AccountIdSchema,
  number: z.number().int().min(1).max(600),
  entryIds: z
    .array(EntryIdSchema)
    .max(5)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'duplicated_entry' }),
})
export type SettleLoanInstallmentRequest = z.infer<typeof SettleLoanInstallmentRequestSchema>

export const LoanScheduleSchema = z.strictObject({
  accountId: AccountIdSchema,
  ...schedule,
  /** Cuotas pagadas, con sus asientos vigentes. */
  settled: z.array(
    z.strictObject({ number: z.number().int().min(1).max(600), entryIds: z.array(EntryIdSchema).min(1).max(5) }),
  ),
})
export type LoanSchedule = z.infer<typeof LoanScheduleSchema>

export const SavedLoanScheduleSchema = z.strictObject({
  outcome: z.enum(['created', 'replayed']),
  accountId: AccountIdSchema,
})
export type SavedLoanSchedule = z.infer<typeof SavedLoanScheduleSchema>

export const LOAN_RPC = {
  set_loan_schedule: { request: SetLoanScheduleRequestSchema, response: SavedLoanScheduleSchema },
  settle_loan_installment: { request: SettleLoanInstallmentRequestSchema, response: SavedLoanScheduleSchema },
} as const
