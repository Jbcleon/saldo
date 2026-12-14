import type { AccountId, EntryId, FxQuote, Money, RecordOperation, UnitCode } from '@/contracts'
import { money } from '@/contracts'
import { ACCOUNTS as SHARED } from './journal'

/** Intenciones sintéticas para los casos compartidos. Los importes son magnitudes en la unidad menor de cada cuenta. */

/** Las cuentas de los casos compartidos, una tarjeta en dólares y un crédito en pesos. */
export const ACCOUNTS = {
  ...SHARED,
  dollarCard: { id: '00000000-0000-4000-8000-000000000008', unit: 'USD', productKind: 'credit_card' },
  loan: { id: '00000000-0000-4000-8000-000000000009', unit: 'CLP', productKind: 'consumer_loan' },
} as const

export type AccountKey = keyof typeof ACCOUNTS
export const idOf = (key: AccountKey) => ACCOUNTS[key].id as AccountId
export const entryId = (n: number) => `00000000-0000-4000-9000-${n.toString().padStart(12, '0')}` as EntryId

export const quote = (base: UnitCode, rate: string, unit: UnitCode = 'CLP'): FxQuote => ({
  base,
  quote: unit,
  rate,
  date: '2026-01-15',
  source: base === 'CLF' ? 'official' : 'operation',
  reference: base === 'CLF' ? 'Publicación UF sintética' : null,
  ...(base === 'CLF' ? { provider: 'sii_uf' as const } : {}),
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

type Charges = { interest?: bigint | undefined; fees?: bigint | undefined; insurance?: bigint | undefined }

/** Pago de una cuota: `out` es todo lo que se paga y `principal`, lo que reduce la deuda. */
export const installment = (
  [from, out]: [AccountKey, bigint],
  [to, principal]: [AccountKey, bigint],
  charges: Charges,
  fxQuotes: FxQuote[] = [],
  fee = 0n,
  unit: UnitCode = ACCOUNTS[to].unit,
): RecordOperation => {
  const of = (minor: bigint | undefined): Money | null => (minor === undefined ? null : money(unit, minor))
  const operation = transfer('debt_payment', [from, out], [to, principal], fxQuotes, fee)
  return {
    ...(operation as Extract<RecordOperation, { type: 'debt_payment' }>),
    charges: { interest: of(charges.interest), fees: of(charges.fees), insurance: of(charges.insurance) },
  }
}
