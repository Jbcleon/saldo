import { z } from 'zod'
import { FxQuoteSchema, PositiveMoneySchema } from './money'
import { AccountIdSchema, EntryIdSchema, LabelSchema } from './primitives'

const quotes = { fxQuotes: z.array(FxQuoteSchema).max(4) }

/** Evidencia de la porción original devuelta, distinta del importe efectivamente liquidado. */
export const RefundPortionSchema = z.strictObject({ amount: PositiveMoneySchema, reference: LabelSchema })

const transfer = {
  fromAccountId: AccountIdSchema,
  toAccountId: AccountIdSchema,
  amountOut: PositiveMoneySchema,
  amountIn: PositiveMoneySchema,
  /** Comisión de quien transfiere, aparte de `amountOut` y en la unidad de origen. */
  fee: PositiveMoneySchema.nullable(),
}

/**
 * Lo que una cuota cobra además del capital, en la unidad del crédito. Es gasto y no disminuye la deuda. `fees` son las
 * comisiones del acreedor. No vale para tarjetas: sus intereses aumentan la deuda al facturarse.
 */
export const LoanChargesSchema = z
  .strictObject({
    interest: PositiveMoneySchema.nullable(),
    fees: PositiveMoneySchema.nullable(),
    insurance: PositiveMoneySchema.nullable(),
  })
  .refine(({ interest, fees, insurance }) => interest !== null || fees !== null || insurance !== null, {
    message: 'empty',
  })
export type LoanCharges = z.infer<typeof LoanChargesSchema>

/** Intención contable persistida para recomprobar el asiento con posiciones confiables en la misma transacción. */
export const OperationDetailsSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...quotes,
    type: z.enum(['expense', 'income']),
    accountId: AccountIdSchema,
    amount: PositiveMoneySchema,
  }),
  z.strictObject({
    ...quotes,
    type: z.literal('own_transfer'),
    ...transfer,
  }),
  z.strictObject({
    ...quotes,
    type: z.literal('debt_payment'),
    /** Con `charges`, `amountOut` es el pago completo y `amountIn`, solo el capital. */
    ...transfer,
    /** Se omite si el pago es solo capital. */
    charges: LoanChargesSchema.optional(),
  }),
  z.strictObject({
    ...quotes,
    type: z.literal('refund'),
    accountId: AccountIdSchema,
    /** Liquidación realmente recibida. */
    amount: PositiveMoneySchema,
    relatedEntryId: EntryIdSchema,
    /** null requiere revisión; no se deduce del importe recibido. */
    historicalPortion: RefundPortionSchema.nullable(),
  }),
])
export type OperationDetails = z.infer<typeof OperationDetailsSchema>
