import type {
  AccountPosition,
  ErrorCode,
  FxQuote,
  JournalDraft,
  OperationBasis,
  OperationDraft,
  Posting,
  RecordOperation,
} from '@/contracts'
import { money } from '@/contracts'
import { account, carrying, clp, draft, foreign, system, VALID_DRAFTS } from './journal'
import { ACCOUNTS, type AccountKey, entryId, installment, quote, refund, single, transfer } from './operations'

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
    | {
        code: 'ok'
        expense?: bigint
        fx?: bigint
        uf?: bigint
        /** Ajuste de redondeo neto: positivo si es ganancia. */
        rounding?: bigint
        costOut?: bigint
        unmeasured?: boolean
        /** Asiento completo, salvo la intención y la cobertura. */
        draft?: JournalDraft
      }
    | { code: ErrorCode }
}

type Holdings = Partial<Record<AccountKey, readonly [quantity: bigint, cost: bigint] | null>>
/** Lectura confiable de las cuentas de la operación. Una posición omitida está vacía; `null` es desconocida. */
const read = (operation: RecordOperation, holdings: Holdings = {}): OperationBasis => {
  const ids: string[] =
    'amountOut' in operation ? [operation.fromAccountId, operation.toAccountId] : [operation.accountId]
  return {
    bookUnit: 'CLP',
    accounts: (Object.keys(ACCOUNTS) as AccountKey[])
      .filter((key) => ids.includes(ACCOUNTS[key].id))
      .map((key) => {
        const held = holdings[key]
        const [quantity, cost] = held ?? [0n, 0n]
        return position(key, quantity, cost, held !== null)
      }),
    refundOf: null,
    officialQuotes: operation.fxQuotes.filter((q) => q.source === 'official'),
  }
}

const golden = (name: string, operation: RecordOperation, holdings?: Holdings): FinancialCase => {
  const expected = VALID_DRAFTS[name]
  if (expected === undefined) throw new Error(`falta el asiento: ${name}`)
  return { name, operation, basis: read(operation, holdings), expected: { code: 'ok', draft: expected } }
}
const rejected = (name: string, code: ErrorCode, operation: RecordOperation, holdings?: Holdings): FinancialCase => ({
  name,
  operation,
  basis: read(operation, holdings),
  expected: { code },
})

const at = (rate: string) => [quote('USD', rate)]
const pesoPurchase = {
  ...original,
  ...draft('expense', [clp(account('bank'), -40_000n), clp(system('expense'), 40_000n)]),
}
const pesoRefund = (into: bigint): Pick<FinancialCase, 'operation' | 'basis'> => {
  const operation = refund('mortgage', into, original.id, [uf], money('CLP', 40_000n))
  return {
    operation,
    basis: {
      ...read(operation),
      refundOf: { entry: pesoPurchase, refunded: { amount: zero, book: zero, otherBook: zero } },
    },
  }
}

// 25,6407 UF × 39.000,55 = 1.000.001,4 → 1.000.001. Con cuatro decimales, 25,6407 es la cantidad más cercana a todo
// pago entre 1.000.000 y 1.000.003 pesos.
const payUf = (clpPaid: bigint, ufCredited: bigint, rate = '39000.55', fee = 0n) =>
  transfer('debt_payment', ['bank', clpPaid], ['mortgage', ufCredited], [quote('CLF', rate)], fee)
const paid = (
  name: string,
  operation: RecordOperation,
  expected: { uf: bigint; rounding: bigint },
  holdings?: Holdings,
): FinancialCase => ({
  name,
  operation,
  basis: read(operation, holdings),
  expected: { code: 'ok', fx: 0n, ...expected },
})

const official: FxQuote = {
  ...fx,
  rate: '910',
  source: 'official',
  provider: 'bcch_fx',
  reference: 'Dólar observado sintético',
}
const officialEuro: FxQuote = { ...official, base: 'EUR', rate: '1000', reference: 'Publicación EUR sintética' }
const documented: FxQuote = { ...fx, rate: '905', reference: 'Comprobante sintético' }
const spend = (fxQuotes: FxQuote[], occurredOn = '2026-01-15', key: 'dollars' | 'euros' = 'dollars') => ({
  ...single('expense', key, 10_000n, fxQuotes),
  occurredOn,
  postedOn: '2026-01-19',
})
const valued = (name: string, operation: RecordOperation, expense: bigint): FinancialCase => ({
  name,
  operation,
  basis: read(operation),
  expected: { code: 'ok', expense },
})

/** Casos de intención + lectura confiable: el motor y las RPC deben producir el mismo asiento o el mismo código. */
export const FINANCIAL_CASES: FinancialCase[] = [
  golden('compra con débito', single('expense', 'bank', 15_990n)),
  golden('compra con tarjeta', single('expense', 'card', 15_990n)),
  golden('pago de tarjeta, sin repetir el gasto', transfer('debt_payment', ['bank', 100_000n], ['card', 100_000n])),
  golden(
    'transferencia propia con comisión',
    transfer('own_transfer', ['bank', 50_000n], ['savings', 50_000n], [], 300n),
  ),
  golden('compra en dólares', single('expense', 'dollars', 1_005n, at('950.10'))),
  golden('empate de redondeo', single('expense', 'dollars', 100n, at('950.50'))),
  golden(
    'pago de hipoteca en UF',
    transfer('debt_payment', ['bank', 481_485n], ['mortgage', 123_456n], [quote('CLF', '39000.55')]),
  ),
  golden(
    'ganancia de cambio realizada al vender dólares',
    transfer('own_transfer', ['dollars', 10_000n], ['bank', 95_000n], at('950')),
    { dollars: [10_000n, 90_000n] },
  ),
  golden('pérdida de cambio realizada al gastar dólares', single('expense', 'dollars', 1_000n, at('850')), {
    dollars: [1_000n, 9_000n],
  }),
  golden(
    'transferencia entre dos monedas extranjeras',
    transfer('own_transfer', ['dollars', 10_000n], ['euros', 9_200n], [...at('950'), quote('EUR', '1030')]),
    { dollars: [10_000n, 95_000n] },
  ),
  golden(
    'transferencia propia en dólares, al costo histórico',
    transfer('own_transfer', ['dollars', 4_000n], ['dollarSavings', 4_000n]),
    { dollars: [10_000n, 90_000n] },
  ),
  golden('importe mayor que el entero seguro de JavaScript', single('income', 'bank', 9_007_199_254_740_993n)),
  rejected(
    'una transferencia propia no llega a una deuda',
    'invalid_input',
    transfer('own_transfer', ['bank', 1n], ['card', 1n]),
  ),
  rejected(
    'una transferencia propia no sale de una deuda',
    'invalid_input',
    transfer('own_transfer', ['card', 1n], ['bank', 1n]),
  ),
  rejected(
    'un pago de deuda no llega a un activo',
    'invalid_input',
    transfer('debt_payment', ['bank', 1n], ['savings', 1n]),
  ),
  rejected(
    'un pago de deuda no sale de otra deuda',
    'invalid_input',
    transfer('debt_payment', ['card', 1n], ['mortgage', 1n]),
  ),
  rejected(
    'una transferencia necesita dos cuentas',
    'invalid_input',
    transfer('own_transfer', ['bank', 1n], ['bank', 1n]),
  ),
  rejected(
    'lo que no llega al destino es una comisión',
    'unbalanced',
    transfer('own_transfer', ['bank', 2n], ['savings', 1n]),
  ),
  rejected(
    'el costo de un saldo desconocido no se traslada',
    'review_required',
    transfer('own_transfer', ['dollars', 1n], ['dollarSavings', 1n], at('950')),
    { dollars: null },
  ),
  paid(
    'pago parcial en UF: reajuste y redondeo separados',
    payUf(1_000_000n, 256_407n),
    { uf: -14n, rounding: 1n },
    {
      mortgage: [-1_000_000n, -3_900_000n],
    },
  ),
  paid('pago en UF con redondeo en contra', payUf(1_000_003n, 256_407n), { uf: 0n, rounding: -2n }),
  paid('pago en UF con equivalente exacto', payUf(1_000_001n, 256_407n), { uf: 0n, rounding: 0n }),
  paid('pago en UF con comisión declarada y redondeo', payUf(1_000_000n, 256_407n, '39000.55', 500n), {
    uf: 0n,
    rounding: 1n,
  }),
  // 1.000.002 ÷ 4 = 250.000,5: la mitad se aleja de cero.
  paid('empate de redondeo en un pago en UF', payUf(1_000_002n, 250_001n, '40000'), { uf: 0n, rounding: 2n }),
  rejected('el otro lado del empate en UF requiere revisión', 'review_required', payUf(1_000_002n, 250_000n, '40000')),
  paid(
    'liquidación completa en UF con redondeo',
    payUf(1_000_000n, 256_407n),
    { uf: -1n, rounding: 1n },
    { mortgage: [-256_407n, -1_000_000n] },
  ),
  rejected('un peso menos que el redondeo admisible', 'review_required', payUf(999_999n, 256_407n)),
  rejected('un peso más que el redondeo admisible', 'review_required', payUf(1_000_004n, 256_407n)),
  rejected('una liquidación en UF incompleta', 'review_required', payUf(1_000_000n, 256_408n), {
    mortgage: [-256_408n, -1_000_005n],
  }),
  // 1 ÷ 5.000 = 0,0002 UF. Con 0,0001 UF la conversión también da 1 peso, pero no es la cantidad más cercana.
  rejected(
    'una cantidad de UF que no es la más cercana, aunque coincida en pesos',
    'review_required',
    payUf(1n, 1n, '5000'),
    { mortgage: [-1n, -1n] },
  ),
  paid('la cantidad de UF más cercana con un valor bajo', payUf(1n, 2n, '5000'), { uf: 0n, rounding: 0n }),
  rejected('un interés incluido en el pago en UF', 'review_required', payUf(1_000_500n, 256_407n)),
  valued('la tasa efectiva documentada tiene prioridad sobre la oficial', spend([official, documented]), 90_500n),
  valued('la oficial tiene prioridad sobre una tasa sin documentar', spend([fx, official]), 91_000n),
  valued(
    'una tasa de la operación tiene prioridad sobre una manual',
    spend([{ ...fx, rate: '890', source: 'manual' }, fx]),
    90_000n,
  ),
  valued(
    'el dólar observado del viernes vale el domingo',
    spend([{ ...official, date: '2026-01-16' }], '2026-01-18'),
    91_000n,
  ),
  valued(
    'una publicación oficial en euros vale en su fecha',
    spend([{ ...officialEuro, date: '2026-01-16' }], '2026-01-16', 'euros'),
    100_000n,
  ),
  ...(['2026-01-17', '2026-01-18'] as const).map((on) =>
    rejected(
      `una publicación en euros del viernes no vale el fin de semana: ${on}`,
      'review_required',
      spend([{ ...officialEuro, date: '2026-01-16' }], on, 'euros'),
    ),
  ),
  ...(['operation', 'manual'] as const).map((source) =>
    rejected(
      `una tasa del viernes que no es oficial no vale el domingo: ${source}`,
      'review_required',
      spend([{ ...documented, source, date: '2026-01-16' }], '2026-01-18'),
    ),
  ),
  rejected(
    'el dólar observado del viernes no vale el lunes',
    'review_required',
    spend([{ ...official, date: '2026-01-16' }], '2026-01-19'),
  ),
  valued(
    'la UF usa su valor oficial aunque exista otra tasa documentada',
    single('expense', 'mortgage', 10_000n, [{ ...documented, base: 'CLF', rate: '41000' }, uf]),
    40_000n,
  ),
  rejected(
    'una liquidación en UF con un cargo incluido requiere revisión',
    'review_required',
    transfer('debt_payment', ['bank', 41_000n], ['mortgage', 10_000n], [uf]),
  ),
  {
    name: 'una devolución en la misma moneda por menos dinero requiere revisión',
    operation: refund('dollars', 9_500n, original.id, at('900'), money('USD', 10_000n)),
    basis: { ...refundBasis, accounts: [position('dollars', 0n, 0n)] },
    expected: { code: 'review_required' },
  },
  rejected(
    'la cantidad en otra moneda no cabe en el rango',
    'out_of_range',
    single('income', 'dollars', 1n, at('900')),
    { dollars: [max, 10n] },
  ),
  rejected(
    'el costo en otra moneda no cabe en el rango',
    'out_of_range',
    single('income', 'dollars', 100n, at('900')),
    {
      dollars: [10n, max],
    },
  ),
  {
    name: 'compra en pesos devuelta en UF por su valor oficial',
    ...pesoRefund(10_000n),
    expected: { code: 'ok', expense: -40_000n, fx: 0n, uf: 0n },
  },
  {
    name: 'compra en pesos devuelta en UF por otro valor requiere revisión',
    ...pesoRefund(10_100n),
    expected: { code: 'review_required' },
  },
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

/**
 * Asientos alterados: parten del que construye el motor y cambian algo sin tocar la intención. Todos suman cero y
 * cumplen el contrato; solo los delata recalcular con las posiciones confiables. Ambas fronteras deben rechazarlos.
 */
export type ForgedCase = {
  name: string
  operation: RecordOperation
  basis: OperationBasis
  forge: (draft: OperationDraft) => OperationDraft
}

const forged = (
  name: string,
  operation: RecordOperation,
  holdings: Holdings,
  forge: ForgedCase['forge'],
): ForgedCase => ({ name, operation, basis: read(operation, holdings), forge })
const replace = (postings: Posting[]) => (from: OperationDraft) => ({ ...from, postings })

const sale = transfer('own_transfer', ['dollars', 100n], ['bank', 900n], at('900'))
const spending = single('expense', 'dollars', 100n, at('900'))
const held: Holdings = { dollars: [10_000n, 90_000n] }

const loan = { kind: 'account', id: id('loan') } as const
const posted = (name: string, operation: RecordOperation, postings: Posting[], holdings?: Holdings): FinancialCase => ({
  name,
  operation,
  basis: read(operation, holdings),
  expected: { code: 'ok', draft: draft('debt_payment', postings) },
})
const ufLoan = [quote('CLF', '39000.55')]
const parts = { interest: 55_000n, fees: 1_000n, insurance: 4_000n }

/**
 * Cuotas de créditos. El capital reduce la deuda y no es gasto; el interés, las comisiones y los seguros son gasto y no la
 * reducen. Van aparte hasta que la base los admita, y entonces se ejecutan junto con `FINANCIAL_CASES`.
 */
export const LOAN_CASES: FinancialCase[] = [
  posted(
    'cuota en pesos con todos sus cargos',
    installment(['bank', 100_000n], ['loan', 80_000n], { interest: 15_000n, fees: 2_000n, insurance: 3_000n }),
    [
      clp(account('bank'), -100_000n),
      clp(loan, 80_000n),
      clp(system('interest'), 15_000n),
      clp(system('fees'), 2_000n),
      clp(system('insurance'), 3_000n),
    ],
  ),
  posted(
    'cuota solo con seguro, y comisión del banco por transferir',
    installment(['bank', 100_000n], ['loan', 97_000n], { insurance: 3_000n }, [], 300n),
    [clp(account('bank'), -100_300n), clp(loan, 97_000n), clp(system('fees'), 300n), clp(system('insurance'), 3_000n)],
  ),
  posted(
    'la comisión del banco no se mezcla con la del crédito',
    installment(['bank', 100_000n], ['loan', 99_000n], { fees: 1_000n }, [], 300n),
    [clp(account('bank'), -100_300n), clp(loan, 99_000n), clp(system('fees'), 300n), clp(system('fees'), 1_000n)],
  ),
  // 15 UF × 39.000,55 = 585.008,25 → 585.008. El capital, 9 UF, son 351.005. Los 234.003 restantes se reparten en
  // 214.502,75, 3.900,05 y 15.600,2: el peso que falta va al interés, que tiene el mayor residuo.
  posted('cuota en UF', installment(['bank', 585_008n], ['mortgage', 90_000n], parts, ufLoan), [
    clp(account('bank'), -585_008n),
    foreign(account('mortgage'), 'CLF', 90_000n, '39000.55', 351_005n),
    clp(system('interest'), 214_503n),
    clp(system('fees'), 3_900n),
    clp(system('insurance'), 15_600n),
  ]),
  // 585.010 también corresponde a 15 UF. El reajuste es solo del capital: se debía a 350.000.
  posted(
    'cuota en UF con reajuste y redondeo, separados del interés',
    installment(['bank', 585_010n], ['mortgage', 90_000n], parts, ufLoan),
    [
      clp(account('bank'), -585_010n),
      foreign(account('mortgage'), 'CLF', 90_000n, '39000.55', 351_005n),
      clp(system('interest'), 214_503n),
      clp(system('fees'), 3_900n),
      clp(system('insurance'), 15_600n),
      carrying(account('mortgage'), 'CLF', -1_005n),
      clp(system('uf_loss'), 1_005n),
      clp(system('rounding_loss'), 2n),
    ],
    { mortgage: [-90_000n, -350_000n] },
  ),
  posted(
    'cuota pagada en dólares: la diferencia de cambio no es interés',
    installment(['dollars', 10_000n], ['loan', 80_000n], { interest: 14_000n }, at('950')),
    [
      foreign(account('dollars'), 'USD', -10_000n, '950', -95_000n),
      clp(loan, 80_000n),
      clp(system('interest'), 14_000n),
      clp(system('fx_loss'), 1_000n),
    ],
  ),
  rejected(
    'una cuota que no suma lo pagado',
    'unbalanced',
    installment(['bank', 100_000n], ['loan', 80_000n], { interest: 19_999n }),
  ),
  rejected(
    'una cuota en UF que no corresponde a los pesos pagados',
    'review_required',
    installment(['bank', 585_011n], ['mortgage', 90_000n], parts, ufLoan),
  ),
  rejected(
    'una cuota en UF sin el valor oficial',
    'review_required',
    installment(['bank', 585_008n], ['mortgage', 90_000n], parts),
  ),
  rejected(
    'cargos en otra unidad que la del crédito',
    'unit_mismatch',
    installment(['bank', 585_008n], ['mortgage', 90_000n], parts, ufLoan, 0n, 'CLP'),
  ),
  rejected(
    'el interés de una tarjeta no se registra al pagarla',
    'invalid_input',
    installment(['bank', 100_000n], ['card', 80_000n], { interest: 20_000n }),
  ),
]

const paidLoan = installment(['bank', 100_000n], ['loan', 80_000n], { interest: 20_000n })
export const FORGED_LOAN_CASES: ForgedCase[] = [
  forged(
    'un interés presentado como capital',
    paidLoan,
    {},
    replace([clp(account('bank'), -100_000n), clp(loan, 100_000n)]),
  ),
  forged(
    'un capital presentado como interés',
    paidLoan,
    {},
    replace([clp(account('bank'), -100_000n), clp(loan, 10_000n), clp(system('interest'), 90_000n)]),
  ),
  forged(
    'un interés presentado como seguro',
    paidLoan,
    {},
    replace([clp(account('bank'), -100_000n), clp(loan, 80_000n), clp(system('insurance'), 20_000n)]),
  ),
]

export const FORGED_CASES: ForgedCase[] = [
  forged(
    'una salida sin destino presentada como pérdida de cambio',
    sale,
    held,
    replace([foreign(account('dollars'), 'USD', -100n, '900', -900n), clp(system('fx_loss'), 900n)]),
  ),
  forged('un costo inventado con su contrapartida', spending, held, (from) => ({
    ...from,
    postings: [...from.postings, carrying(account('dollars'), 'USD', -900_000n), clp(system('fx_loss'), 900_000n)],
  })),
  forged(
    'una transferencia en sentido contrario',
    transfer('own_transfer', ['bank', 900n], ['savings', 900n]),
    {},
    replace([clp(account('bank'), 900n), clp(account('savings'), -900n)]),
  ),
  forged(
    'un destino distinto al de la intención',
    transfer('own_transfer', ['bank', 900n], ['savings', 900n]),
    {},
    replace([clp(account('bank'), -900n), clp(account('card'), 900n)]),
  ),
  forged(
    'un importe distinto al de la intención',
    single('expense', 'bank', 900n),
    {},
    replace([clp(account('bank'), -901n), clp(system('expense'), 901n)]),
  ),
  forged(
    'un costo histórico alterado',
    transfer('own_transfer', ['dollars', 100n], ['dollarSavings', 100n]),
    held,
    (from) => ({
      ...from,
      postings: from.postings.map((p, i) => ({ ...p, bookAmount: money('CLP', i === 0 ? -1n : 1n) })),
    }),
  ),
  forged(
    'un reajuste de UF presentado como cambio de moneda',
    transfer('debt_payment', ['bank', 40_000n], ['mortgage', 10_000n], [uf]),
    { mortgage: [-10_000n, -39_000n] },
    (from) => ({
      ...from,
      postings: from.postings.map((p) =>
        p.account.kind === 'system' && p.account.role === 'uf_loss' ? { ...p, account: system('fx_loss') } : p,
      ),
    }),
  ),
  forged('un redondeo presentado como reajuste de UF', payUf(1_000_000n, 256_407n), {}, (from) => ({
    ...from,
    postings: from.postings.map((p) =>
      p.account.kind === 'system' && p.account.role === 'rounding_gain' ? { ...p, account: system('uf_gain') } : p,
    ),
  })),
  forged('un cargo presentado como redondeo', payUf(1_000_001n, 256_407n), {}, (from) => ({
    ...from,
    postings: [
      ...from.postings.map((p, i) => (i === 0 ? clp(account('bank'), -1_000_501n) : p)),
      clp(system('rounding_loss'), 500n),
    ],
  })),
  forged('un costo desconocido que no se declara', spending, { dollars: null }, (from) => ({
    ...from,
    unmeasuredFx: [],
  })),
  {
    name: 'una devolución que descuenta lo liquidado y no el gasto histórico',
    operation: refund('bank', 80_000n, entryId(1), [], money('USD', 10_000n)),
    basis: refundBasis,
    forge: replace([clp(account('bank'), 80_000n), clp(system('expense'), -80_000n)]),
  },
]
