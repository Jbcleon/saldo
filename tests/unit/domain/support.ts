import type {
  AccountId,
  JournalDraft,
  JournalEntry,
  MeasuredAggregateMoney,
  Posting,
  Result,
  SystemAccountRole,
} from '@/contracts'
import { money, PRODUCT_CLASS } from '@/contracts'
import type { AccountState, OperationContext, Position, UnitOf } from '@/domain/ledger'
import { ACCOUNTS, type AccountKey, entryId, idOf } from '../../cases/operations'

export * from '../../cases/operations'

export const keyOf = (id: AccountId) =>
  (Object.keys(ACCOUNTS) as AccountKey[]).find((key) => idOf(key) === id) ?? 'bank'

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
          isCard: ACCOUNTS[key].productKind === 'credit_card',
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
