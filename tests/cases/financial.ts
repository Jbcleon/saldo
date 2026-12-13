import type { AccountPosition, FxQuote, OperationBasis, RecordOperation } from '@/contracts'
import { money } from '@/contracts'
import { ACCOUNTS, account, clp, draft, foreign, system } from './journal'

const key = { source: 'manual', connectionId: null, reference: 'synthetic-command' } as const
const common = {
  idempotency: key,
  occurredOn: '2026-01-15',
  postedOn: '2026-01-16',
  description: 'Caso sintético',
  fxQuotes: [],
}
const id = (name: keyof typeof ACCOUNTS) => ACCOUNTS[name].id as AccountPosition['accountId']
const position = (
  name: keyof typeof ACCOUNTS,
  quantity: bigint,
  cost: bigint,
  openingKnown = true,
): AccountPosition => ({
  accountId: id(name),
  productKind: ACCOUNTS[name].productKind,
  unit: ACCOUNTS[name].unit,
  status: 'open',
  version: 1,
  openingKnown,
  quantity: money(ACCOUNTS[name].unit, quantity),
  cost: money('CLP', cost),
})
const fx: FxQuote = { base: 'USD', quote: 'CLP', rate: '900', date: '2026-01-15', source: 'operation', reference: null }
const uf: FxQuote = {
  base: 'CLF',
  quote: 'CLP',
  rate: '40000',
  date: '2026-01-15',
  source: 'official',
  provider: 'sii_uf',
  reference: 'Publicación UF sintética',
}
const original = {
  ...draft('expense', [foreign(account('dollars'), 'USD', -10000n, '900', -90000n), clp(system('expense'), 90000n)]),
  id: '00000000-0000-4000-9000-000000000001' as NonNullable<OperationBasis['refundOf']>['entry']['id'],
  reverses: null,
  reversedBy: null,
  recordedAt: '2026-01-16T00:00:00Z',
  unmeasuredFx: [],
  unmeasuredUf: [],
}
const zero = money('CLP', 0n)
const refundBasis: OperationBasis = {
  bookUnit: 'CLP',
  accounts: [position('bank', 0n, 0n)],
  refundOf: { entry: original, refunded: { amount: money('USD', 0n), book: zero, otherBook: zero } },
}
const max = 2n ** 63n - 1n

export type FinancialCase = {
  name: string
  operation: RecordOperation
  basis: OperationBasis
  expected:
    | { code: 'ok'; expense?: bigint; fx?: bigint; uf?: bigint; costOut?: bigint; unmeasured?: boolean }
    | { code: 'review_required' | 'out_of_range' }
}

/** Casos de intención + lectura confiable, ejecutables también contra la próxima versión de las RPC. */
export const FINANCIAL_CASES: FinancialCase[] = [
  ...[0n, max - 1n].map(
    (cost): FinancialCase => ({
      name: `traslado exacto de costo ${cost === 0n ? 'cero' : 'en el límite'}`,
      operation: {
        ...common,
        type: 'own_transfer',
        fromAccountId: id('dollars'),
        toAccountId: id('dollarSavings'),
        amountOut: money('USD', cost === 0n ? 2n : max),
        amountIn: money('USD', cost === 0n ? 2n : max),
        fee: null,
      },
      basis: {
        bookUnit: 'CLP',
        accounts: [position('dollars', cost === 0n ? 2n : max, cost), position('dollarSavings', 0n, 0n)],
        refundOf: null,
      },
      expected: { code: 'ok', costOut: -cost, fx: 0n },
    }),
  ),
  {
    name: 'límite de la posición después de un ingreso',
    operation: { ...common, type: 'income', accountId: id('bank'), amount: money('CLP', 1n) },
    basis: { bookUnit: 'CLP', accounts: [position('bank', max, max)], refundOf: null },
    expected: { code: 'out_of_range' },
  },
  ...[100000n, 80000n].map(
    (settled): FinancialCase => ({
      name: `devolución total liquidada por ${settled}`,
      operation: {
        ...common,
        type: 'refund',
        accountId: id('bank'),
        amount: money('CLP', settled),
        relatedEntryId: original.id,
        historicalPortion: { amount: money('USD', 10000n), reference: 'Devolución total confirmada sintética' },
      },
      basis: refundBasis,
      expected: { code: 'ok', expense: -90000n, fx: settled - 90000n },
    }),
  ),
  {
    name: 'devolución sin evidencia de la porción original',
    operation: {
      ...common,
      type: 'refund',
      accountId: id('bank'),
      amount: money('CLP', 80000n),
      relatedEntryId: original.id,
      historicalPortion: null,
    },
    basis: refundBasis,
    expected: { code: 'review_required' },
  },
  {
    name: 'reajuste de UF separado',
    operation: {
      ...common,
      type: 'debt_payment',
      fromAccountId: id('bank'),
      toAccountId: id('mortgage'),
      amountOut: money('CLP', 40000n),
      amountIn: money('CLF', 10000n),
      fee: null,
      fxQuotes: [uf],
    },
    basis: {
      bookUnit: 'CLP',
      accounts: [position('bank', 40000n, 40000n), position('mortgage', -10000n, -39000n)],
      refundOf: null,
      officialQuotes: [uf],
    },
    expected: { code: 'ok', uf: -1000n, fx: 0n },
  },
  {
    name: 'cotización futura requiere revisión',
    operation: {
      ...common,
      type: 'expense',
      accountId: id('dollars'),
      amount: money('USD', 100n),
      fxQuotes: [{ ...fx, date: '2027-01-15' }],
    },
    basis: { bookUnit: 'CLP', accounts: [position('dollars', 100n, 900n)], refundOf: null },
    expected: { code: 'review_required' },
  },
  ...(['income', 'expense'] as const).map(
    (type): FinancialCase => ({
      name: `cobertura de costo desconocido en ${type}`,
      operation: { ...common, type, accountId: id('dollars'), amount: money('USD', 100n), fxQuotes: [fx] },
      basis: { bookUnit: 'CLP', accounts: [position('dollars', 0n, 0n, false)], refundOf: null },
      expected: { code: 'ok', unmeasured: true },
    }),
  ),
]
