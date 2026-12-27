import { z } from 'zod'
import {
  JournalDraftSchema,
  OperationDraftSchema,
  PositionVersionSchema,
  PRODUCT_KINDS,
  RefundedSchema,
} from './ledger'
import { FxQuoteSchema, MoneySchema, PositiveMoneySchema } from './money'
import { OperationDetailsSchema } from './operation-details'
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
const operation = { ...intent, description: LabelSchema }

// Intenciones del usuario. Los importes son magnitudes positivas; el dominio decide débitos y créditos.
// Pendientes: avances en efectivo, desembolsos de préstamos, intereses de tarjetas y cuotas sin capital.
export const RecordOperationSchema = z.discriminatedUnion('type', [
  OperationDetailsSchema.options[0].extend(operation),
  OperationDetailsSchema.options[1].extend(operation),
  OperationDetailsSchema.options[2].extend(operation),
  OperationDetailsSchema.options[3].extend(operation),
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

/**
 * Saldo inicial de una cuenta creada sin conocerlo, o cuya apertura se revirtió. Es el saldo natural a su fecha de
 * apertura, no el actual. Cero es una respuesta válida y distinta de desconocido.
 */
export const RecordOpeningSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  accountId: AccountIdSchema,
  openingBalance: MoneySchema,
  fxQuotes: z.array(FxQuoteSchema).max(1),
})
export type RecordOpening = z.infer<typeof RecordOpeningSchema>

// Solicitudes a la frontera transaccional. Cada una corresponde a una RPC y a una sola transacción.
/**
 * Lo que se leyó para calcular el asiento. La base lo compara con los datos vigentes, con las cuentas bloqueadas y en
 * la misma transacción; si algo cambió, falla con `stale_position` y no escribe nada.
 */
export const PostingBasisSchema = z
  .strictObject({
    /** Todas las cuentas producto del asiento, incluida la moneda base: también se comprueban sus límites. */
    positions: z.array(z.strictObject({ accountId: AccountIdSchema, version: PositionVersionSchema })).max(2),
    /** Lo ya devuelto del gasto original. Solo en devoluciones, donde es obligatorio. */
    refunded: RefundedSchema.nullable(),
  })
  .refine((basis) => new Set(basis.positions.map((p) => p.accountId)).size === basis.positions.length, {
    message: 'duplicated_account',
    path: ['positions'],
  })
export type PostingBasis = z.infer<typeof PostingBasisSchema>

/**
 * La idempotencia se resuelve primero. La huella cubre solo lo que decidió el usuario: `intent`, `occurredOn`, `postedOn`
 * y `description`. No incluye `basis`, partidas ni cobertura, que se derivan de los saldos y pueden cambiar en un
 * reintento. Con la misma huella se devuelve el asiento original; con otra, `idempotency_conflict`. Tras
 * `stale_position` se recalcula con la misma clave.
 */
export const PostEntryRequestSchema = z
  .strictObject({ idempotency: IdempotencyKeySchema, draft: OperationDraftSchema, basis: PostingBasisSchema })
  .refine((request) => (request.draft.kind === 'refund') === (request.basis.refunded !== null), {
    message: 'refund_basis',
    path: ['basis', 'refunded'],
  })
export type PostEntryRequest = z.infer<typeof PostEntryRequestSchema>

/** Clave y contenido exacto de la huella de una operación, para saber si ya se registró sin volver a calcularla. */
export const RecordedQuerySchema = z.strictObject({
  ...intent,
  description: LabelSchema,
  intent: OperationDetailsSchema,
})
export type RecordedQuery = z.infer<typeof RecordedQuerySchema>

/**
 * La base calcula el asiento inverso con las cuentas bloqueadas: mismas partidas y tasas, con signo contrario.
 *
 * Si una cuenta en otra unidad queda con cantidad cero y costo distinto de cero, el mismo asiento lo cierra: un ajuste
 * de costo lo lleva a cero y `fx_gain` o `fx_loss` (`uf_gain` o `uf_loss` si está en UF) recibe la contrapartida exacta.
 * La cobertura `unmeasuredFx` y `unmeasuredUf` se copia del asiento original. No se cierra ni se comprueba el costo
 * de una cuenta con apertura desconocida.
 *
 * Falla con `already_reversed` si ya se revirtió; con `not_reversible` si es una reversión, si es un gasto con
 * devoluciones vigentes o si dejaría un costo de signo contrario al saldo, caso en que primero se revierten las salidas
 * posteriores; con `account_closed` si alguna de sus cuentas está cerrada; y con `out_of_range` si el saldo resultante no
 * cabe en `Money`. Los casos están en `tests/cases/reversal`.
 */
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
 * Apertura posterior. `opening` tiene la misma forma que en `OpenAccountRequest`, con la partida de la cuenta en
 * `{ kind: 'account', id }` y la fecha de apertura de la cuenta; `null` declara un saldo inicial cero. La base lo
 * reconstruye y solo acepta uno idéntico. La huella es la solicitud sin `idempotency`.
 *
 * Falla con `already_opened` si la apertura ya se conoce y con `account_closed` si la cuenta está cerrada. En una cuenta
 * en otra unidad cuya cantidad o costo registrados no sean cero falla con `review_required`: el costo promedio de lo que
 * ya salió no se puede reconstruir sin una regla aprobada.
 */
export const RecordOpeningRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  accountId: AccountIdSchema,
  opening: JournalDraftSchema.nullable(),
})
export type RecordOpeningRequest = z.infer<typeof RecordOpeningRequestSchema>

/** Saldo observado al cierre de un día civil en Chile, para una cuenta líquida en CLP. */
export const RecordBalanceCutSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  accountId: AccountIdSchema,
  through: CalendarDateSchema,
  balance: MoneySchema.safeExtend({ unit: z.literal('CLP') }),
})
export type RecordBalanceCut = z.infer<typeof RecordBalanceCutSchema>

export const BalanceCutSchema = z.strictObject({
  accountId: AccountIdSchema,
  through: CalendarDateSchema,
})
export type BalanceCut = z.infer<typeof BalanceCutSchema>

export const RecordedBalanceCutSchema = BalanceCutSchema.extend({
  outcome: z.enum(['created', 'replayed']),
  entryId: EntryIdSchema.nullable(),
})
export type RecordedBalanceCut = z.infer<typeof RecordedBalanceCutSchema>

/**
 * Cierra una cuenta sin escribir asientos. Falla con `balance_unknown` si no se conoce su apertura, con
 * `balance_not_zero` si su cantidad o su costo no son cero, con `account_closed` si otro comando ya la cerró y con
 * `invalid_input` si `closedOn` es anterior a su apertura o a su último movimiento. Desde entonces ningún asiento puede
 * tocarla, tampoco una reversión. La huella es la solicitud sin `idempotency`.
 */
export const CloseAccountRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  accountId: AccountIdSchema,
  closedOn: CalendarDateSchema,
})
export type CloseAccountRequest = z.infer<typeof CloseAccountRequestSchema>

export const DeleteUnusedAccountRequestSchema = CloseAccountRequestSchema.omit({ closedOn: true })
export type DeleteUnusedAccountRequest = z.infer<typeof DeleteUnusedAccountRequestSchema>

export const SplitSchema = z.strictObject({ categoryId: CategoryIdSchema, amount: PositiveMoneySchema })
export type Split = z.infer<typeof SplitSchema>

/**
 * Reemplaza la clasificación completa de un asiento, con auditoría y sin tocar sus partidas. Las divisiones van en la
 * unidad original del movimiento y la base exige que sumen exactamente su importe; una lista vacía lo deja sin
 * categoría. No se clasifican aperturas, transferencias propias, pagos de deuda ni diferencias de cambio.
 */
export const ClassifyEntryRequestSchema = z
  .strictObject({
    idempotency: IdempotencyKeySchema,
    entryId: EntryIdSchema,
    splits: z.array(SplitSchema).max(50),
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

export const ClosedAccountSchema = z.strictObject({ outcome, accountId: AccountIdSchema })
export type ClosedAccount = z.infer<typeof ClosedAccountSchema>

/** Nombre y contrato de cada RPC. Reciben un único `jsonb` llamado `request` con la solicitud tal cual. */
export const LEDGER_RPC = {
  post_journal_entry: { request: PostEntryRequestSchema, response: PostedEntrySchema },
  reverse_journal_entry: { request: ReverseEntryRequestSchema, response: PostedEntrySchema },
  classify_entry: { request: ClassifyEntryRequestSchema, response: PostedEntrySchema },
  open_account: { request: OpenAccountRequestSchema, response: OpenedAccountSchema },
  record_opening: { request: RecordOpeningRequestSchema, response: OpenedAccountSchema },
  record_balance_cut: { request: RecordBalanceCutSchema, response: RecordedBalanceCutSchema },
  delete_isolated_account: { request: DeleteUnusedAccountRequestSchema, response: ClosedAccountSchema },
  delete_unused_account: { request: DeleteUnusedAccountRequestSchema, response: ClosedAccountSchema },
  close_account: { request: CloseAccountRequestSchema, response: ClosedAccountSchema },
} as const
