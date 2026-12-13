import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  AggregateMoneySchema,
  JournalDraftSchema,
  MeasuredAggregateMoneySchema,
  money,
  PostEntryRequestSchema,
} from '@/contracts'
import {
  balancesOf,
  buildOpening,
  buildOperation,
  buildReversal,
  operationContext,
  resultOf,
  sumMeasured,
  validateDraft,
  validateOpeningRequest,
  validatePostRequest,
  valuate,
} from '@/domain/ledger'
import { aggregateOf, quoteApplicability } from '@/domain/money'
import { FINANCIAL_CASES } from '../../cases/financial'
import { account, carrying, clp, draft, foreign, system } from '../../cases/journal'
import {
  bookOf,
  codeOf,
  confirm,
  contextOf,
  expectOk,
  idOf,
  knownMinor,
  quote,
  realizedOf,
  refund,
  refundOf,
  single,
  systemOf,
  transfer,
} from './support'

describe('intenciones y lecturas compartidas con persistencia', () => {
  it.each(FINANCIAL_CASES)('$name', ({ operation, basis, expected }) => {
    const context = operationContext(basis)
    const result = buildOperation(operation, context)
    expect(codeOf(result)).toBe(expected.code)
    if (!result.ok || expected.code !== 'ok') return
    const built = result.value
    expect(codeOf(validateDraft(built.draft, context))).toBe('ok')
    PostEntryRequestSchema.parse({ idempotency: operation.idempotency, draft: built.draft, basis: built.basis })
    expect(
      codeOf(
        validatePostRequest({ idempotency: operation.idempotency, draft: built.draft, basis: built.basis }, context),
      ),
    ).toBe('ok')
    const p = built.draft.postings
    if (expected.expense !== undefined) expect(systemOf(p, 'expense')).toBe(expected.expense)
    if (expected.fx !== undefined) expect(realizedOf(p)).toBe(expected.fx)
    if (expected.uf !== undefined) expect(-(systemOf(p, 'uf_gain') + systemOf(p, 'uf_loss'))).toBe(expected.uf)
    if (expected.costOut !== undefined) {
      expect(bookOf(p, 'dollars')).toBe(expected.costOut)
      expect(p.every((posting) => posting.fx === null && posting.valuation === 'carryover')).toBe(true)
    }
    if (expected.unmeasured) {
      const read = JournalDraftSchema.parse(JSON.parse(JSON.stringify(built.draft)))
      expect(read.unmeasuredFx).toEqual([idOf('dollars')])
      expect(expectOk(resultOf(expectOk(balancesOf([read], 'CLP')), 'CLP')).fxRealized).toEqual({
        state: 'unknown',
        reasons: ['opening_unknown'],
      })
    }
  })
})

it('exige una intención comprobable y rechaza una salida sin cuenta destino', () => {
  const forged = draft('own_transfer', [
    foreign(account('dollars'), 'USD', -100n, '900', -900n),
    clp(system('fx_loss'), 900n),
  ])
  expect(validateDraft(forged, contextOf()).ok).toBe(false)
  expect(
    PostEntryRequestSchema.safeParse({
      idempotency: single('expense', 'bank', 1n).idempotency,
      draft: forged,
      basis: { positions: [], refunded: null },
    }).success,
  ).toBe(false)
  const built = expectOk(
    buildOperation(transfer('own_transfer', ['dollars', 100n], ['bank', 900n], [quote('USD', '900')]), contextOf()),
  )
  const changed = { ...built.draft, postings: forged.postings }
  expect(codeOf(validateDraft(changed, contextOf()))).toBe('invalid_input')
})

it('recomprueba la apertura y rechaza un costo o cobertura modificados', () => {
  const request = expectOk(
    buildOpening(
      {
        idempotency: single('income', 'bank', 1n).idempotency,
        name: 'Cuenta sintética',
        institution: null,
        productKind: 'checking',
        unit: 'USD',
        openedOn: '2026-01-15',
        openingBalance: money('USD', 100n),
        fxQuotes: [quote('USD', '900')],
      },
      'CLP',
    ),
  )
  expect(codeOf(validateOpeningRequest(request, 'CLP'))).toBe('ok')
  if (request.opening === null) throw new Error('Falta la apertura')
  const altered = { ...request, opening: { ...request.opening, unmeasuredFx: [idOf('dollars')] } }
  expect(codeOf(validateOpeningRequest(altered, 'CLP'))).toBe('invalid_input')
  expect(codeOf(validateOpeningRequest({ ...request, openingKnown: false }, 'CLP'))).toBe('invalid_input')
})

it('recalcula el ajuste de costo y la cuenta de realización a partir de la posición confiable', () => {
  const context = contextOf({ dollars: { quantity: 10000n, cost: 90000n } })
  const built = expectOk(buildOperation(single('expense', 'dollars', 100n, [quote('USD', '900')]), context))
  const changed = {
    ...built.draft,
    postings: [...built.draft.postings, carrying(account('dollars'), 'USD', -900000n), clp(system('fx_loss'), 900000n)],
  }
  expect(codeOf(validateDraft(changed, context))).toBe('invalid_input')
  expect(codeOf(validateDraft({ ...built.draft, unmeasuredFx: [idOf('dollars')] }, context))).toBe('invalid_input')
})

it('mantiene el desconocimiento después de serializar y lo cancela con la reversión en el mismo período', () => {
  const ctx = contextOf({ dollars: null })
  const original = confirm(
    expectOk(buildOperation(single('income', 'dollars', 100n, [quote('USD', '900')]), ctx)).draft,
  )
  const reverse = expectOk(
    buildReversal(
      original,
      { reversedOn: '2026-02-01', reason: 'Corrección sintética' },
      { accounts: ctx.accounts, hasActiveRefunds: false },
    ),
  )
  expect(expectOk(resultOf(expectOk(balancesOf([original, reverse], 'CLP')), 'CLP')).fxRealized.state).toBe('known')
  expect(expectOk(resultOf(expectOk(balancesOf([reverse], 'CLP')), 'CLP')).fxRealized.state).toBe('unknown')
})

it('reconoce la realización al cubrir un sobregiro con un traslado al costo', () => {
  const ctx = contextOf({ dollars: { quantity: 100n, cost: 900n }, dollarSavings: { quantity: -100n, cost: -950n } })
  const built = expectOk(buildOperation(transfer('own_transfer', ['dollars', 100n], ['dollarSavings', 100n]), ctx))
  expect(bookOf(built.draft.postings, 'dollarSavings')).toBe(950n)
  expect(realizedOf(built.draft.postings)).toBe(50n)
  expect(codeOf(validateDraft(built.draft, ctx))).toBe('ok')
})

it('una porción cuyo costo asignado es cero conserva el costo restante y su cantidad', () => {
  const context = contextOf({ dollars: { quantity: 3n, cost: 1n } })
  const built = expectOk(buildOperation(transfer('own_transfer', ['dollars', 1n], ['dollarSavings', 1n]), context))
  expect(bookOf(built.draft.postings, 'dollars')).toBe(0n)
  expect(bookOf(built.draft.postings, 'dollarSavings')).toBe(0n)
  expect(realizedOf(built.draft.postings)).toBe(0n)
  expect(codeOf(validateDraft(built.draft, context))).toBe('ok')
})

it('un ingreso posterior hace alcanzable el borde de costo sin exigir tasas sintéticas', () => {
  const max = 2n ** 63n - 1n
  const history: ReturnType<typeof confirm>[] = []
  const ctx = () =>
    contextOf({
      dollars: expectOk(balancesOf(history, 'CLP')).accounts.get(idOf('dollars')) ?? { quantity: 0n, cost: 0n },
    })
  for (const op of [
    single('income', 'dollars', max, [quote('USD', '100')]),
    single('expense', 'dollars', 1n, [quote('USD', '100')]),
    single('income', 'dollars', 1n, [quote('USD', '1')]),
  ]) {
    history.push(confirm(expectOk(buildOperation(op, ctx())).draft, history.length + 1))
  }
  expect(ctx().accounts.get(idOf('dollars'))?.position).toEqual({ quantity: max, cost: max - 1n })
  const built = expectOk(buildOperation(transfer('own_transfer', ['dollars', max], ['dollarSavings', max]), ctx()))
  expect(bookOf(built.draft.postings, 'dollars')).toBe(-(max - 1n))
})

it('impide exceder el rango al recibir una transferencia y al revertir una salida', () => {
  const max = 2n ** 63n - 1n
  expect(
    codeOf(
      buildOperation(
        transfer('own_transfer', ['bank', 1n], ['savings', 1n]),
        contextOf({ savings: { quantity: max, cost: max } }),
      ),
    ),
  ).toBe('out_of_range')
  const original = confirm(expectOk(buildOperation(single('expense', 'bank', 1n), contextOf())).draft)
  expect(
    codeOf(
      buildReversal(
        original,
        { reversedOn: '2026-02-01', reason: 'Corrección sintética' },
        { accounts: contextOf({ bank: { quantity: max, cost: max } }).accounts, hasActiveRefunds: false },
      ),
    ),
  ).toBe('out_of_range')
})

it('la versión de las cuentas en moneda base es obligatoria y una lectura cambiada se rechaza', () => {
  const op = single('income', 'bank', 1n)
  const context = contextOf()
  const built = expectOk(buildOperation(op, context))
  const request = { idempotency: op.idempotency, draft: built.draft, basis: built.basis }
  expect(codeOf(validatePostRequest({ ...request, basis: { ...request.basis, positions: [] } }, context))).toBe(
    'invalid_input',
  )
  expect(
    codeOf(
      validatePostRequest(
        { ...request, basis: { ...request.basis, positions: [{ accountId: idOf('bank'), version: 2 }] } },
        context,
      ),
    ),
  ).toBe('stale_position')
})

it('agrega exactamente más de 64 bits con cobertura y contrato propios', () => {
  const max = 2n ** 63n - 1n
  const entries = [
    confirm(expectOk(buildOperation(single('income', 'bank', max), contextOf())).draft),
    confirm(expectOk(buildOperation(single('income', 'savings', max), contextOf())).draft, 2),
  ]
  const measured = expectOk(resultOf(expectOk(balancesOf(entries, 'CLP')), 'CLP')).income
  expect(knownMinor(measured)).toBe(2n * max)
  expect(MeasuredAggregateMoneySchema.parse(JSON.parse(JSON.stringify(measured)))).toEqual(measured)
  expect(expectOk(sumMeasured([measured, measured], 'CLP'))).toEqual({
    state: 'known',
    value: aggregateOf('CLP', 4n * max),
  })
  expect(AggregateMoneySchema.safeParse({ unit: 'CLP', scale: 0, minor: '1'.repeat(79) }).success).toBe(false)
})

it('los totales de un período no se confunden con la posición actual de la cuenta', () => {
  const max = 2n ** 63n - 1n
  const first = expectOk(
    buildOperation(single('expense', 'bank', max), contextOf({ bank: { quantity: max, cost: max } })),
  ).draft
  const second = expectOk(buildOperation(single('expense', 'bank', max), contextOf())).draft
  expect(knownMinor(expectOk(resultOf(expectOk(balancesOf([first, second], 'CLP')), 'CLP')).expense)).toBe(2n * max)
})

it('reparte parciales históricas en distintas monedas y conserva el cierre exacto', () => {
  const original = confirm(
    expectOk(buildOperation(single('expense', 'dollars', 3n, [quote('USD', '333.4')]), contextOf())).draft,
  )
  let done = 0n,
    credited = 0n
  for (const [unit, settled, portion] of [
    ['bank', 7n, 1n],
    ['dollars', 2n, 2n],
  ] as const) {
    const built = expectOk(
      buildOperation(
        refund(unit, settled, original.id, unit === 'dollars' ? [quote('USD', '500')] : [], money('USD', portion)),
        contextOf({}, { refundOf: refundOf(original, done, credited) }),
      ),
    )
    done += portion
    credited -= systemOf(built.draft.postings, 'expense')
  }
  expect(credited).toBe(10n)
})

it('toda posición conocida y todo costo no negativo representable se puede trasladar exactamente', () => {
  fc.assert(
    fc.property(
      fc.bigInt({ min: 1n, max: 2n ** 63n - 1n }),
      fc.bigInt({ min: 0n, max: 2n ** 63n - 1n }),
      (quantity, cost) => {
        const ctx = contextOf({ dollars: { quantity, cost } })
        const built = expectOk(
          buildOperation(transfer('own_transfer', ['dollars', quantity], ['dollarSavings', quantity]), ctx),
        )
        expect(bookOf(built.draft.postings, 'dollars')).toBe(-cost)
        expect(bookOf(built.draft.postings, 'dollarSavings')).toBe(cost)
        expect(realizedOf(built.draft.postings)).toBe(0n)
      },
    ),
    { seed: 467801, numRuns: 3000 },
  )
})

it('una cotización oficial necesita procedencia y coincidencia con la lectura confiable', () => {
  const valid = FINANCIAL_CASES.find((c) => c.name === 'reajuste de UF separado')
  if (valid === undefined) throw new Error('Falta el caso compartido')
  const context = operationContext(valid.basis)
  expect(codeOf(buildOperation(valid.operation, { ...context, officialQuotes: [] }))).toBe('review_required')
  expect(
    codeOf(
      buildOperation(
        { ...valid.operation, fxQuotes: valid.operation.fxQuotes.map((q) => ({ ...q, rate: '41000' })) },
        context,
      ),
    ),
  ).toBe('review_required')
})

it('la valorización de UF separa reajuste, cambio y procedencia oficial', () => {
  const fx = quote('CLF', '40000')
  const value = expectOk(valuate({ quantity: 10000n, cost: 39000n }, 'CLF', 'CLP', fx, '2026-01-15', [fx]))
  expect(value.ufUnrealized).toEqual({ state: 'known', value: money('CLP', 1000n) })
  expect(value.fxUnrealized).toEqual({ state: 'known', value: money('CLP', 0n) })
  expect(expectOk(valuate({ quantity: 10000n, cost: 39000n }, 'CLF', 'CLP', fx, '2026-01-15')).value.state).toBe(
    'unknown',
  )
  expect(expectOk(valuate({ quantity: 10000n, cost: 39000n }, 'CLF', 'CLP', fx, '2026-01-16', [fx])).value.state).toBe(
    'unknown',
  )
})

it('una liquidación UF en pesos usa el valor oficial y no disfraza descuentos o cargos como cambio', () => {
  const originalFx = quote('CLF', '39000'),
    currentFx = quote('CLF', '40000')
  const original = confirm(
    expectOk(
      buildOperation(
        single('expense', 'mortgage', 10000n, [originalFx]),
        contextOf({}, { officialQuotes: [originalFx] }),
      ),
    ).draft,
  )
  const context = contextOf({}, { refundOf: refundOf(original), officialQuotes: [currentFx] })
  const operation = refund('bank', 40000n, original.id, [currentFx], money('CLF', 10000n))
  const built = expectOk(buildOperation(operation, context))
  expect(systemOf(built.draft.postings, 'expense')).toBe(-39000n)
  expect(systemOf(built.draft.postings, 'uf_gain')).toBe(-1000n)
  expect(realizedOf(built.draft.postings)).toBe(0n)
  expect(codeOf(buildOperation({ ...operation, amount: money('CLP', 40010n) }, context))).toBe('review_required')
})

it('el arrastre BCCh solo admite fines de semana y conserva fecha y advertencia', () => {
  const fx = {
    ...quote('USD', '900'),
    source: 'official' as const,
    provider: 'bcch_fx' as const,
    reference: 'Publicación sintética',
    date: '2026-01-16',
  }
  expect(quoteApplicability(fx, '2026-01-18')).toBe('carried_forward')
  expect(() => quoteApplicability(fx, '2026-01-19')).toThrow()
  const value = expectOk(valuate({ quantity: 100n, cost: 850n }, 'USD', 'CLP', fx, '2026-01-18', [fx]))
  expect(value.value.state).toBe('estimated')
  expect(value.quote?.date).toBe('2026-01-16')
  expect(expectOk(valuate({ quantity: 100n, cost: 850n }, 'USD', 'CLP', fx, '2026-01-15', [fx])).value.state).toBe(
    'unknown',
  )
})
