import { z } from 'zod'
import { FxQuoteSchema, PositiveMoneySchema } from './money'
import { AccountIdSchema, EntryIdSchema, LabelSchema } from './primitives'

const quotes = { fxQuotes: z.array(FxQuoteSchema).max(4) }

/** Evidencia de la porción original devuelta, distinta del importe efectivamente liquidado. */
export const RefundPortionSchema = z.strictObject({ amount: PositiveMoneySchema, reference: LabelSchema })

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
    type: z.enum(['own_transfer', 'debt_payment']),
    fromAccountId: AccountIdSchema,
    toAccountId: AccountIdSchema,
    amountOut: PositiveMoneySchema,
    amountIn: PositiveMoneySchema,
    fee: PositiveMoneySchema.nullable(),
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
