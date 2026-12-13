import type {
  AccountId,
  EntryId,
  FxQuote,
  JournalDraft,
  JournalEntry,
  MeasuredAggregateMoney,
  Posting,
  RecordOperation,
  Result,
  SystemAccountRole,
  UnitCode,
} from '@/contracts'
import { money, PRODUCT_CLASS } from '@/contracts'
import type { AccountState, OperationContext, Position, UnitOf } from '@/domain/ledger'
import { ACCOUNTS as SHARED } from '../../cases/journal'

/** Las cuentas de los casos compartidos y una tarjeta en dólares, para pagar una deuda en la misma moneda extranjera. */
export const ACCOUNTS = {
  ...SHARED,
  dollarCard: { id: '00000000-0000-4000-8000-000000000008', unit: 'USD', productKind: 'credit_card' },
} as const

export type AccountKey = keyof typeof ACCOUNTS
export const idOf = (key: AccountKey) => ACCOUNTS[key].id as AccountId
export const keyOf = (id: AccountId) =>
  (Object.keys(ACCOUNTS) as AccountKey[]).find((key) => idOf(key) === id) ?? 'bank'
export const entryId = (n: number) => `00000000-0000-4000-9000-${n.toString().padStart(12, '0')}` as EntryId

export const unitOf: UnitOf = (ref) =>
  ref.kind === 'account' ? Object.values(ACCOUNTS).find(({ id }) => id === ref.id)?.unit : undefined

export function expectOk<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`se esperaba éxito: ${result.error.code} ${result.error.detail ?? ''}`)
  return result.value
}
export const codeOf = (result: Result<unknown>) => (result.ok ? 'ok' : result.error.code)

export const knownMinor = (value: MeasuredAggregateMoney) => {
  if (value.state !== 'known') throw new Error('Se esperaba un agregado conocido')
  return BigInt(value.value.minor)
}

export const quote = (base: UnitCode, rate: string, unit: UnitCode = 'CLP'): FxQuote => ({
  base,
  quote: unit,
  rate,
  date: '2026-01-15',
  source: base === 'CLF' ? 'official' : 'operation',
  reference: base === 'CLF' ? 'Publicación UF sintética' : null,
  ...(base === 'CLF' ? { provider: 'sii_uf' as const } : {}),
})

/** Contexto con las cuentas de los casos compartidos. Una posición omitida está vacía; `null` es desconocida. */
export const contextOf = (
  positions: Partial<Record<AccountKey, Position | null>> = {},
  extra: Partial<OperationContext> = {},
): OperationContext => ({
  bookUnit: 'CLP',
  accounts: new Map(
    (Object.keys(ACCOUNTS) as AccountKey[]).map((key): [AccountId, AccountState] => {
      const position = positions[key]
      return [
        idOf(key),
        {
          unit: ACCOUNTS[key].unit,
          class: PRODUCT_CLASS[ACCOUNTS[key].productKind],
          status: 'open',
          version: 1,
          position: position === undefined ? { quantity: 0n, cost: 0n } : position,
          recorded: position ?? { quantity: 0n, cost: 0n },
        },
      ]
    }),
  ),
  refundOf: null,
  ...extra,
})

/** Gasto original y lo ya devuelto de él: cantidad en su unidad, gasto descontado y descontado en otra unidad. */
export const refundOf = (
  entry: JournalEntry,
  amount = 0n,
  book = 0n,
  otherBook = 0n,
): OperationContext['refundOf'] => ({
  entry,
  refunded: {
    amount: money(entry.postings[0]?.amount.unit ?? 'CLP', amount),
    book: money('CLP', book),
    otherBook: money('CLP', otherBook),
  },
})

const base = (fxQuotes: FxQuote[]) => ({
  idempotency: { source: 'manual' as const, connectionId: null, reference: 'prueba' },
  occurredOn: '2026-01-15',
  postedOn: '2026-01-16',
  description: 'Caso sintético',
  fxQuotes,
})

export const single = (
  type: 'expense' | 'income',
  key: AccountKey,
  amount: bigint,
  fxQuotes: FxQuote[] = [],
): RecordOperation => ({ ...base(fxQuotes), type, accountId: idOf(key), amount: money(ACCOUNTS[key].unit, amount) })

export const refund = (
  key: AccountKey,
  amount: bigint,
  related: EntryId,
  fxQuotes: FxQuote[] = [],
  historicalAmount = money(ACCOUNTS[key].unit, amount),
): Extract<RecordOperation, { type: 'refund' }> => ({
  ...base(fxQuotes),
  type: 'refund',
  accountId: idOf(key),
  amount: money(ACCOUNTS[key].unit, amount),
  relatedEntryId: related,
  historicalPortion: { amount: historicalAmount, reference: 'Porción original sintética confirmada' },
})

export const transfer = (
  type: 'own_transfer' | 'debt_payment',
  [from, out]: [AccountKey, bigint],
  [to, into]: [AccountKey, bigint],
  fxQuotes: FxQuote[] = [],
  fee = 0n,
): RecordOperation => ({
  ...base(fxQuotes),
  type,
  fromAccountId: idOf(from),
  toAccountId: idOf(to),
  amountOut: money(ACCOUNTS[from].unit, out),
  amountIn: money(ACCOUNTS[to].unit, into),
  fee: fee === 0n ? null : money(ACCOUNTS[from].unit, fee),
})

export const confirm = (draft: JournalDraft, n = 1): JournalEntry => ({
  ...draft,
  id: entryId(n),
  reverses: null,
  reversedBy: null,
  recordedAt: '2026-01-16T12:00:00Z',
})

const sumWhere = (postings: readonly Posting[], keep: (posting: Posting) => boolean) =>
  postings.filter(keep).reduce((sum, posting) => sum + BigInt(posting.bookAmount.minor), 0n)

export const bookOf = (postings: readonly Posting[], key: AccountKey) =>
  sumWhere(postings, ({ account }) => account.kind === 'account' && account.id === idOf(key))
export const systemOf = (postings: readonly Posting[], role: SystemAccountRole) =>
  sumWhere(postings, ({ account }) => account.kind === 'system' && account.role === role)
/** Diferencia realizada neta: positiva si es ganancia. */
export const realizedOf = (postings: readonly Posting[]) =>
  -(systemOf(postings, 'fx_gain') + systemOf(postings, 'fx_loss'))
