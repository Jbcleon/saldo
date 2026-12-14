import { z } from 'zod'
import { FxQuoteSchema, MoneySchema } from './money'
import { OperationDetailsSchema } from './operation-details'
import { AccountIdSchema, CalendarDateSchema, EntryIdSchema, InstantSchema, LabelSchema } from './primitives'
import { UNIT_CODES } from './units'

export const ACCOUNT_CLASSES = ['asset', 'liability', 'equity', 'income', 'expense'] as const
export type AccountClass = (typeof ACCOUNT_CLASSES)[number]

/** Productos del usuario (decisión 1.1) y la clase contable que les corresponde. */
export const PRODUCT_CLASS = {
  checking: 'asset',
  demand: 'asset',
  cash: 'asset',
  savings: 'asset',
  investment: 'asset',
  physical_asset: 'asset',
  loan_granted: 'asset',
  credit_card: 'liability',
  personal_loan: 'liability',
  consumer_loan: 'liability',
  mortgage: 'liability',
} as const satisfies Record<string, AccountClass>
export type ProductKind = keyof typeof PRODUCT_CLASS
export const PRODUCT_KINDS = Object.keys(PRODUCT_CLASS) as [ProductKind, ...ProductKind[]]

/** Cuentas nominales que la persistencia crea una vez por propietario. Las categorías no son cuentas. */
export const SYSTEM_ACCOUNTS = {
  opening_balance: 'equity',
  income: 'income',
  expense: 'expense',
  fees: 'expense',
  interest: 'expense',
  /** Seguros asociados a un crédito. */
  insurance: 'expense',
  /** Diferencias de cambio realizadas: nunca se suman a los ingresos y gastos ordinarios. */
  fx_gain: 'income',
  fx_loss: 'expense',
  /** Reajustes realizados de saldos en UF: tampoco son ordinarios y se informan aparte del cambio de moneda. */
  uf_gain: 'income',
  uf_loss: 'expense',
  /**
   * Ajuste de redondeo al pagar en pesos una deuda en UF. No es reajuste, interés ni comisión: solo existe porque los
   * pesos pagados no tienen un equivalente exacto en UF con cuatro decimales.
   */
  rounding_gain: 'income',
  rounding_loss: 'expense',
} as const satisfies Record<string, AccountClass>
export type SystemAccountRole = keyof typeof SYSTEM_ACCOUNTS
export const SYSTEM_ACCOUNT_ROLES = Object.keys(SYSTEM_ACCOUNTS) as [SystemAccountRole, ...SystemAccountRole[]]

/** `opening` apunta a la cuenta que se crea en la misma operación y solo vale en `OpenAccountRequest`. */
export const AccountRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('account'), id: AccountIdSchema }),
  z.strictObject({ kind: z.literal('system'), role: z.enum(SYSTEM_ACCOUNT_ROLES) }),
  z.strictObject({ kind: z.literal('opening') }),
])
export type AccountRef = z.infer<typeof AccountRefSchema>

/**
 * Débito positivo, crédito negativo. `amount` conserva la cantidad original y `bookAmount` la expresa en la
 * unidad de contabilización. Si ambas unidades coinciden, son iguales y `fx` es null; si difieren, `fx` es
 * obligatorio y `bookAmount` es `amount × rate` redondeado a la unidad menor, con la mitad lejos de cero.
 *
 * Ajuste de costo: al salir un saldo en otra unidad, una partida con `amount` cero y `fx` null
 * lleva su costo contable al promedio ponderado, y `fx_gain` o `fx_loss` (`uf_gain` o `uf_loss` si la cuenta está en
 * UF) recibe la contrapartida exacta en el mismo asiento. Así la cantidad original no cambia y la diferencia realizada queda separada. La no realizada no es una
 * partida: solo existe en las vistas. Por eso todo ajuste acompaña a un movimiento con `fx` de la misma cuenta.
 *
 * En una transferencia propia en la misma moneda, `valuation: 'carryover'` conserva cantidad y costo con `fx: null`.
 * El costo puede ser cero. Cubrir una posición opuesta realiza su diferencia; no se genera una tasa sintética.
 */
export const PostingSchema = z.strictObject({
  account: AccountRefSchema,
  amount: MoneySchema,
  bookAmount: MoneySchema,
  fx: FxQuoteSchema.nullable(),
  /** Traslado exacto de costo histórico; no es conversión ni tasa sintética. */
  valuation: z.literal('carryover').optional(),
})
export type Posting = z.infer<typeof PostingSchema>

export const ENTRY_KINDS = [
  'opening',
  'expense',
  'income',
  'own_transfer',
  'debt_payment',
  'refund',
  'reversal',
] as const

/**
 * Cuentas nominales que admite cada tipo de asiento; otra falla con `invalid_input`. Así un pago de deuda no repite el
 * gasto y una transferencia propia no crea ingresos. `fx_gain` solo recibe créditos y `fx_loss` solo débitos. Una
 * diferencia de cambio que no es contrapartida de un ajuste de costo exige una partida con `fx`, y solo cabe en
 * `own_transfer`, `debt_payment` y `refund`; en otro caso falla con `fx_mismatch`.
 */
export const ENTRY_SYSTEM_ROLES = {
  opening: ['opening_balance'],
  expense: ['expense', 'fees', 'interest', 'fx_gain', 'fx_loss', 'uf_gain', 'uf_loss'],
  income: ['income', 'fees', 'fx_gain', 'fx_loss', 'uf_gain', 'uf_loss'],
  own_transfer: ['fees', 'fx_gain', 'fx_loss', 'uf_gain', 'uf_loss'],
  debt_payment: [
    'fees',
    'interest',
    'insurance',
    'fx_gain',
    'fx_loss',
    'uf_gain',
    'uf_loss',
    'rounding_gain',
    'rounding_loss',
  ],
  refund: ['expense', 'fx_gain', 'fx_loss', 'uf_gain', 'uf_loss'],
} as const satisfies Record<Exclude<(typeof ENTRY_KINDS)[number], 'reversal'>, readonly SystemAccountRole[]>

/**
 * Asiento propuesto por el dominio. El esquema valida la forma; el dominio y la base validan, cada uno por su
 * cuenta, que `bookAmount` sume cero, que todo esté en `bookUnit` y que cada cuenta reciba su propia unidad.
 * No incluye propietario, identificadores ni hora: los asigna la base.
 */
export const JournalDraftSchema = z.strictObject({
  kind: z.enum(ENTRY_KINDS).exclude(['reversal']),
  occurredOn: CalendarDateSchema,
  postedOn: CalendarDateSchema,
  description: LabelSchema,
  bookUnit: z.enum(UNIT_CODES),
  postings: z.array(PostingSchema).min(2).max(100),
  /** Asiento al que se refiere una devolución. */
  relatedEntryId: EntryIdSchema.nullable(),
  /** Requerida para validar nuevas operaciones; ausente solo en historia del contrato anterior. */
  intent: OperationDetailsSchema.optional(),
  /** Cobertura histórica persistente, también en las reversiones. */
  unmeasuredFx: z.array(AccountIdSchema).max(2).optional(),
  unmeasuredUf: z.array(AccountIdSchema).max(2).optional(),
})
export type JournalDraft = z.infer<typeof JournalDraftSchema>

/** Contrato de escritura vigente. La forma anterior solo se admite para leer historia, nunca para nuevas escrituras. */
export const OperationDraftSchema = JournalDraftSchema.extend({
  kind: z.enum(ENTRY_KINDS).exclude(['opening', 'reversal']),
  intent: OperationDetailsSchema,
  unmeasuredFx: z.array(AccountIdSchema).max(2),
  unmeasuredUf: z.array(AccountIdSchema).max(2),
}).refine(
  (draft) =>
    draft.kind === draft.intent.type &&
    (draft.kind === 'refund') === (draft.relatedEntryId !== null) &&
    (draft.intent.type !== 'refund' || draft.intent.relatedEntryId === draft.relatedEntryId),
  { message: 'intent_mismatch' },
)
export type OperationDraft = z.infer<typeof OperationDraftSchema>
export const LEDGER_CONTRACT_VERSION = 2

/** Asiento confirmado. Es inmutable: se corrige con otro asiento que lo revierte. */
export const JournalEntrySchema = JournalDraftSchema.extend({
  id: EntryIdSchema,
  kind: z.enum(ENTRY_KINDS),
  reverses: EntryIdSchema.nullable(),
  reversedBy: EntryIdSchema.nullable(),
  recordedAt: InstantSchema,
})
export type JournalEntry = z.infer<typeof JournalEntrySchema>

/** Contador por cuenta: aumenta con cada asiento que la toca, incluidas las reversiones. */
export const PositionVersionSchema = z.number().int().min(0)

/** Saldo de una cuenta con signo contable: débito positivo, crédito negativo. Es la suma de sus partidas. */
export const AccountPositionSchema = z
  .strictObject({
    accountId: AccountIdSchema,
    productKind: z.enum(PRODUCT_KINDS),
    unit: z.enum(UNIT_CODES),
    status: z.enum(['open', 'closed']),
    version: PositionVersionSchema,
    /** Si es falso, `quantity` y `cost` solo suman lo registrado y no representan el saldo. */
    openingKnown: z.boolean(),
    quantity: MoneySchema,
    /** Valor contable en la unidad de contabilización. */
    cost: MoneySchema,
  })
  .refine((position) => position.quantity.unit === position.unit, { message: 'unit_mismatch', path: ['quantity'] })
export type AccountPosition = z.infer<typeof AccountPositionSchema>

/** Devoluciones vigentes de un gasto, sin contar las revertidas. */
export const RefundedSchema = z.strictObject({
  /**
   * Suma de `historicalPortion.amount` de las devoluciones vigentes, en la unidad original del gasto. No es lo
   * liquidado: una compra en dólares devuelta en pesos suma los dólares que se devolvieron.
   */
  amount: MoneySchema,
  /** Gasto que ya descontaron esas devoluciones: lo acreditado en `expense`, sin diferencias de cambio ni de UF. */
  book: MoneySchema,
  /** Solo historia anterior; si es distinto de cero requiere reconstruir la asignación antes de nuevas devoluciones. */
  otherBook: MoneySchema,
})
export type Refunded = z.infer<typeof RefundedSchema>

export const OperationBasisQuerySchema = z.strictObject({
  accountIds: z.array(AccountIdSchema).min(1).max(2),
  /** Fecha aplicable para leer publicaciones oficiales, incluyendo el fallback autorizado de la fuente. */
  quotesOn: CalendarDateSchema,
  /** Gasto original de una devolución. */
  relatedEntryId: EntryIdSchema.nullable(),
})
export type OperationBasisQuery = z.infer<typeof OperationBasisQuerySchema>

/** Lo que el dominio necesita para construir una operación. Se lee en una sola consulta, para que sea consistente. */
export const OperationBasisSchema = z.strictObject({
  bookUnit: z.enum(UNIT_CODES),
  accounts: z.array(AccountPositionSchema).min(1).max(2),
  refundOf: z.strictObject({ entry: JournalEntrySchema, refunded: RefundedSchema }).nullable(),
  /** Cotizaciones oficiales obtenidas por el lector confiable; nunca se toman como oficiales por declaración del cliente. */
  officialQuotes: z.array(FxQuoteSchema).max(16).optional(),
})
export type OperationBasis = z.infer<typeof OperationBasisSchema>

/** Unidad de contabilización y publicaciones aplicables a una fecha, para abrir una cuenta que todavía no existe. */
export const QuoteBasisQuerySchema = z.strictObject({ quotesOn: CalendarDateSchema })
export type QuoteBasisQuery = z.infer<typeof QuoteBasisQuerySchema>
export const QuoteBasisSchema = z.strictObject({
  bookUnit: z.enum(UNIT_CODES),
  /** El mismo criterio que `OperationBasis.officialQuotes`. */
  officialQuotes: z.array(FxQuoteSchema).max(16),
})
export type QuoteBasis = z.infer<typeof QuoteBasisSchema>
