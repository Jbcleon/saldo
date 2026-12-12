import { z } from 'zod'
import { JournalDraftSchema, PRODUCT_KINDS } from './ledger'
import { FxQuoteSchema, MoneySchema, PositiveMoneySchema } from './money'
import { AccountIdSchema, CalendarDateSchema, CategoryIdSchema, EntryIdSchema, LabelSchema } from './primitives'
import { UNIT_CODES } from './units'

/**
 * Clave única por propietario + fuente + conexión + referencia. El propietario sale de la sesión y nunca viaja
 * en un comando. La base calcula la huella del contenido: repetir lo mismo devuelve el resultado original y
 * repetir la clave con otro contenido falla con `idempotency_conflict`.
 */
export const IdempotencyKeySchema = z
  .strictObject({
    source: z.enum(['manual', 'file', 'email', 'shortcut', 'api']),
    connectionId: z.uuid().nullable(),
    reference: z.string().min(1).max(200),
  })
  .refine((key) => key.source === 'manual' || key.connectionId !== null, {
    message: 'connection_required',
    path: ['connectionId'],
  })
export type IdempotencyKey = z.infer<typeof IdempotencyKeySchema>

const intent = { idempotency: IdempotencyKeySchema, occurredOn: CalendarDateSchema, postedOn: CalendarDateSchema }
const operation = { ...intent, description: LabelSchema, fxQuotes: z.array(FxQuoteSchema).max(4) }

// Intenciones del usuario. Los importes son magnitudes positivas; el dominio decide débitos y créditos.
export const RecordOperationSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...operation, type: z.literal('expense'), accountId: AccountIdSchema, amount: PositiveMoneySchema }),
  z.strictObject({ ...operation, type: z.literal('income'), accountId: AccountIdSchema, amount: PositiveMoneySchema }),
  z.strictObject({
    ...operation,
    type: z.enum(['own_transfer', 'debt_payment']),
    fromAccountId: AccountIdSchema,
    toAccountId: AccountIdSchema,
    amountOut: PositiveMoneySchema,
    amountIn: PositiveMoneySchema,
    /** Comisión aparte, cobrada en la cuenta de origen. */
    fee: PositiveMoneySchema.nullable(),
  }),
  z.strictObject({
    ...operation,
    type: z.literal('refund'),
    accountId: AccountIdSchema,
    amount: PositiveMoneySchema,
    relatedEntryId: EntryIdSchema,
  }),
])
export type RecordOperation = z.infer<typeof RecordOperationSchema>

export const OpenAccountSchema = z
  .strictObject({
    idempotency: IdempotencyKeySchema,
    name: LabelSchema,
    institution: LabelSchema.nullable(),
    productKind: z.enum(PRODUCT_KINDS),
    unit: z.enum(UNIT_CODES),
    openedOn: CalendarDateSchema,
    /** Saldo natural: lo que se tiene o lo que se debe. `null` es desconocido, que no equivale a cero. */
    openingBalance: MoneySchema.nullable(),
    fxQuotes: z.array(FxQuoteSchema).max(1),
  })
  .refine((c) => c.openingBalance === null || c.openingBalance.unit === c.unit, {
    message: 'unit_mismatch',
    path: ['openingBalance'],
  })
export type OpenAccount = z.infer<typeof OpenAccountSchema>

// Solicitudes a la frontera transaccional. Cada una corresponde a una RPC y a una sola transacción.
export const PostEntryRequestSchema = z.strictObject({ idempotency: IdempotencyKeySchema, draft: JournalDraftSchema })
export type PostEntryRequest = z.infer<typeof PostEntryRequestSchema>

export const ReverseEntryRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  entryId: EntryIdSchema,
  reversedOn: CalendarDateSchema,
  reason: LabelSchema,
})
export type ReverseEntryRequest = z.infer<typeof ReverseEntryRequestSchema>

export const OpenAccountRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  account: z.strictObject({
    name: LabelSchema,
    institution: LabelSchema.nullable(),
    productKind: z.enum(PRODUCT_KINDS),
    unit: z.enum(UNIT_CODES),
    openedOn: CalendarDateSchema,
  }),
  /** Asiento de apertura; `null` si el saldo es desconocido o cero. */
  opening: JournalDraftSchema.nullable(),
  openingKnown: z.boolean(),
})
export type OpenAccountRequest = z.infer<typeof OpenAccountRequestSchema>

/**
 * Reemplaza la clasificación completa de un asiento, con auditoría y sin tocar sus partidas. Las divisiones van en la
 * unidad original del movimiento y la base exige que sumen exactamente su importe; una lista vacía lo deja sin
 * categoría. No se clasifican aperturas, transferencias propias, pagos de deuda ni diferencias de cambio.
 */
export const ClassifyEntryRequestSchema = z
  .strictObject({
    idempotency: IdempotencyKeySchema,
    entryId: EntryIdSchema,
    splits: z.array(z.strictObject({ categoryId: CategoryIdSchema, amount: PositiveMoneySchema })).max(50),
  })
  .refine((c) => new Set(c.splits.map((s) => s.categoryId)).size === c.splits.length, {
    message: 'duplicated_category',
    path: ['splits'],
  })
  .refine((c) => new Set(c.splits.map((s) => s.amount.unit)).size <= 1, { message: 'unit_mismatch', path: ['splits'] })
export type ClassifyEntryRequest = z.infer<typeof ClassifyEntryRequestSchema>

const outcome = z.enum(['created', 'replayed'])
export const PostedEntrySchema = z.strictObject({ outcome, entryId: EntryIdSchema })
export type PostedEntry = z.infer<typeof PostedEntrySchema>

export const OpenedAccountSchema = z.strictObject({
  outcome,
  accountId: AccountIdSchema,
  openingEntryId: EntryIdSchema.nullable(),
})
export type OpenedAccount = z.infer<typeof OpenedAccountSchema>

/** Nombre y contrato de cada RPC. Reciben un único `jsonb` llamado `request` con la solicitud tal cual. */
export const LEDGER_RPC = {
  post_journal_entry: { request: PostEntryRequestSchema, response: PostedEntrySchema },
  reverse_journal_entry: { request: ReverseEntryRequestSchema, response: PostedEntrySchema },
  classify_entry: { request: ClassifyEntryRequestSchema, response: PostedEntrySchema },
  open_account: { request: OpenAccountRequestSchema, response: OpenedAccountSchema },
} as const
