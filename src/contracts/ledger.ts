import { z } from 'zod'
import { FxQuoteSchema, MoneySchema } from './money'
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
  /** Diferencias de cambio realizadas: nunca se suman a los ingresos y gastos ordinarios. */
  fx_gain: 'income',
  fx_loss: 'expense',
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
 * Única excepción: el ajuste de costo. Al salir un saldo en otra unidad, una partida con `amount` cero y `fx` null
 * lleva su costo contable al promedio ponderado, y `fx_gain` o `fx_loss` recibe la contrapartida exacta en el mismo
 * asiento. Así la cantidad original no cambia y la diferencia realizada queda separada. La no realizada no es una
 * partida: solo existe en las vistas. Por eso todo ajuste acompaña a un movimiento con `fx` de la misma cuenta.
 *
 * Una transferencia propia en la misma moneda extranjera no es una venta: ambas partidas usan como tasa el costo
 * promedio del origen (`source: 'operation'`), y no se exige ni se compara con una tasa de mercado.
 */
export const PostingSchema = z.strictObject({
  account: AccountRefSchema,
  amount: MoneySchema,
  bookAmount: MoneySchema,
  fx: FxQuoteSchema.nullable(),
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
  expense: ['expense', 'fees', 'interest', 'fx_gain', 'fx_loss'],
  income: ['income', 'fees', 'fx_gain', 'fx_loss'],
  own_transfer: ['fees', 'fx_gain', 'fx_loss'],
  debt_payment: ['fees', 'interest', 'fx_gain', 'fx_loss'],
  refund: ['expense', 'fx_gain', 'fx_loss'],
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
})
export type JournalDraft = z.infer<typeof JournalDraftSchema>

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
  /** Cantidad devuelta en la unidad original del gasto. */
  amount: MoneySchema,
  /** Gasto que ya descontaron esas devoluciones, en la unidad de contabilización. */
  book: MoneySchema,
  /** Gasto que ya descontaron las devoluciones recibidas en otra unidad. */
  otherBook: MoneySchema,
})
export type Refunded = z.infer<typeof RefundedSchema>

export const OperationBasisQuerySchema = z.strictObject({
  accountIds: z.array(AccountIdSchema).min(1).max(2),
  /** Gasto original de una devolución. */
  relatedEntryId: EntryIdSchema.nullable(),
})
export type OperationBasisQuery = z.infer<typeof OperationBasisQuerySchema>

/** Lo que el dominio necesita para construir una operación. Se lee en una sola consulta, para que sea consistente. */
export const OperationBasisSchema = z.strictObject({
  bookUnit: z.enum(UNIT_CODES),
  accounts: z.array(AccountPositionSchema).min(1).max(2),
  refundOf: z.strictObject({ entry: JournalEntrySchema, refunded: RefundedSchema }).nullable(),
})
export type OperationBasis = z.infer<typeof OperationBasisSchema>
