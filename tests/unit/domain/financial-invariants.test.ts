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
  appliedQuotes,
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
import { FINANCIAL_CASES, FORGED_CASES, FORGED_LOAN_CASES, LOAN_CASES } from '../../cases/financial'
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
  it.each([...FINANCIAL_CASES, ...LOAN_CASES])('$name', ({ operation, basis, expected }) => {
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
    if (expected.draft !== undefined) expect(built.draft).toMatchObject(expected.draft)
    if (expected.expense !== undefined) expect(systemOf(p, 'expense')).toBe(expected.expense)
    if (expected.fx !== undefined) expect(realizedOf(p)).toBe(expected.fx)
    if (expected.uf !== undefined) expect(-(systemOf(p, 'uf_gain') + systemOf(p, 'uf_loss'))).toBe(expected.uf)
    if (expected.rounding !== undefined) {
      expect(-(systemOf(p, 'rounding_gain') + systemOf(p, 'rounding_loss'))).toBe(expected.rounding)
    }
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

describe('asientos alterados', () => {
  it.each([...FORGED_CASES, ...FORGED_LOAN_CASES])('rechaza $name', ({ operation, basis, forge }) => {
    const context = operationContext(basis)
    const built = expectOk(buildOperation(operation, context))
    expect(codeOf(validateDraft(built.draft, context))).toBe('ok')
    const altered = forge(built.draft)
    const request = { idempotency: operation.idempotency, draft: altered, basis: built.basis }
    // La forma y la suma son correctas: no basta el contrato para detectarlos.
    expect(PostEntryRequestSchema.safeParse(request).success).toBe(true)
    expect(altered.postings.reduce((sum, p) => sum + BigInt(p.bookAmount.minor), 0n)).toBe(0n)
    expect(codeOf(validatePostRequest(request, context))).toBe('invalid_input')
  })
})

it('la comprobación no depende del orden de las claves que devuelve jsonb', () => {
  const shuffle = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(shuffle)
    if (typeof value !== 'object' || value === null) return value
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, item]) => [key, shuffle(item)]),
    )
  }
  for (const { operation, basis, expected } of [...FINANCIAL_CASES, ...LOAN_CASES]) {
    if (expected.code !== 'ok') continue
    const built = expectOk(buildOperation(operation, operationContext(basis)))
    const request = { idempotency: operation.idempotency, draft: built.draft, basis: built.basis }
    const context = operationContext(shuffle(basis) as typeof basis)
    expect(codeOf(validatePostRequest(shuffle(request) as typeof request, context))).toBe('ok')
  }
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
  expect(quoteApplicability(fx, '2026-01-18')).toBe('reference')
  expect(() => quoteApplicability(fx, '2026-01-19')).toThrow()
  expect(() => quoteApplicability({ ...fx, quote: 'EUR' }, '2026-01-18')).toThrow()
  for (const on of ['2026-01-17', '2026-01-18']) {
    const value = expectOk(valuate({ quantity: 100n, cost: 850n }, 'USD', 'CLP', fx, on, [fx]))
    const estimated = (minor: bigint) => ({
      state: 'estimated',
      value: money('CLP', minor),
      reasons: ['reference_quote'],
    })
    expect(value.value).toEqual(estimated(900n))
    expect(value.unrealized).toEqual(estimated(50n))
    expect(value.fxUnrealized).toEqual(estimated(50n))
    expect(value.ufUnrealized).toEqual({ state: 'known', value: money('CLP', 0n) })
    expect(value.quote).toEqual({ quote: fx, role: 'reference' })
  }
  expect(expectOk(valuate({ quantity: 100n, cost: 850n }, 'USD', 'CLP', fx, '2026-01-15', [fx]))).toMatchObject({
    value: { state: 'unknown' },
    quote: null,
  })
})

it('un costo desconocido en UF afecta al reajuste, no al cambio de moneda', () => {
  const fx = quote('CLF', '40000')
  const context = contextOf({ mortgage: null }, { officialQuotes: [fx] })
  const { draft: entry } = expectOk(buildOperation(single('expense', 'mortgage', 100n, [fx]), context))
  expect(entry).toMatchObject({ unmeasuredFx: [], unmeasuredUf: [idOf('mortgage')] })
  const result = expectOk(resultOf(expectOk(balancesOf([entry], 'CLP')), 'CLP'))
  expect([result.ufRealized.state, result.fxRealized.state]).toEqual(['unknown', 'known'])
})

it('la reversión de un asiento medido también está medida', () => {
  const context = contextOf({ dollars: { quantity: 100n, cost: 900n } })
  const entry = confirm(
    expectOk(buildOperation(single('expense', 'dollars', 100n, [quote('USD', '950')]), context)).draft,
  )
  const reverse = expectOk(
    buildReversal(
      entry,
      { reversedOn: '2026-02-01', reason: 'Corrección sintética' },
      { accounts: contextOf().accounts, hasActiveRefunds: false },
    ),
  )
  expect(reverse).toMatchObject({ unmeasuredFx: [], unmeasuredUf: [] })
  expect(knownMinor(expectOk(resultOf(expectOk(balancesOf([reverse], 'CLP')), 'CLP')).fxRealized)).toBe(-50n)
})

it('tras revertir una parcial, la siguiente no devuelve gasto de más ni de menos', () => {
  // 1.000 centavos que costaron 2 pesos. Queda vigente 1 centavo que ya descontó 1 peso.
  const entry = confirm(
    expectOk(buildOperation(single('expense', 'dollars', 1_000n, [quote('USD', '0.2')]), contextOf())).draft,
  )
  const back = (portion: bigint, done: bigint, credited: bigint) => {
    const context = contextOf({}, { refundOf: refundOf(entry, done, credited) })
    return -systemOf(
      expectOk(buildOperation(refund('dollars', portion, entry.id, [quote('USD', '0.2')]), context)).draft.postings,
      'expense',
    )
  }
  expect(back(1n, 1n, 1n)).toBe(0n)
  expect(back(998n, 2n, 1n)).toBe(1n)
})

it('la solicitud declara exactamente las cuentas y devoluciones leídas', () => {
  const purchase = confirm(expectOk(buildOperation(single('expense', 'bank', 100n), contextOf())).draft)
  const operation = refund('bank', 40n, purchase.id)
  const built = expectOk(buildOperation(operation, contextOf({}, { refundOf: refundOf(purchase) })))
  const request = { idempotency: operation.idempotency, draft: built.draft, basis: built.basis }
  const extra = { accountId: idOf('savings'), version: 1 }
  const context = contextOf({}, { refundOf: refundOf(purchase) })
  expect(codeOf(validatePostRequest(request, context))).toBe('ok')
  const wider = { ...request, basis: { ...request.basis, positions: [...request.basis.positions, extra] } }
  expect(codeOf(validatePostRequest(wider, context))).toBe('invalid_input')
  // Otra devolución se confirmó entre la lectura y la escritura, y el asiento resultante es el mismo.
  const later = contextOf({}, { refundOf: refundOf(purchase, 10n, 10n) })
  expect(codeOf(validatePostRequest(request, later))).toBe('stale_position')
})

it('la cotización declarada como oficial coincide en tasa, fecha y referencia con la publicada', () => {
  const fx = quote('CLF', '40000')
  const spend = (declared: typeof fx) =>
    buildOperation(single('expense', 'mortgage', 100n, [declared]), contextOf({}, { officialQuotes: [fx] }))
  expect(codeOf(spend(fx))).toBe('ok')
  const unverified = { ok: false, error: { code: 'review_required', detail: 'official_quote_unverified' } }
  expect(spend({ ...fx, rate: '40001' })).toEqual(unverified)
  expect(spend({ ...fx, reference: 'Otra publicación' })).toEqual(unverified)
  const stale = { ...fx, date: '2026-01-14' }
  expect(buildOperation(single('expense', 'mortgage', 100n, [fx]), contextOf({}, { officialQuotes: [stale] }))).toEqual(
    unverified,
  )
})

it('solo el dólar observado se arrastra al fin de semana, también al valorizar', () => {
  const fx = {
    ...quote('EUR', '1000'),
    source: 'official' as const,
    provider: 'bcch_fx' as const,
    reference: 'Publicación sintética',
    date: '2026-01-16',
  }
  const on = (date: string) => expectOk(valuate({ quantity: 100n, cost: 900n }, 'EUR', 'CLP', fx, date, [fx]))
  expect(on('2026-01-16')).toMatchObject({ value: { state: 'known' }, quote: { role: 'current' } })
  for (const date of ['2026-01-17', '2026-01-18']) {
    const missing = { state: 'unknown', reasons: ['source_outdated'] }
    expect(on(date)).toMatchObject({ value: missing, unrealized: missing, fxUnrealized: missing, quote: null })
  }
})

it('una publicación del BCCh que no es de viernes no se arrastra', () => {
  const thursday = {
    ...quote('USD', '900'),
    source: 'official' as const,
    provider: 'bcch_fx' as const,
    reference: 'Publicación sintética',
    date: '2026-01-15',
  }
  expect(quoteApplicability(thursday, '2026-01-15')).toBe('current')
  for (const on of ['2026-01-16', '2026-01-17']) expect(() => quoteApplicability(thursday, on)).toThrow()
})

describe('redondeo de pagos en UF', () => {
  const rate = fc
    .integer({ min: 3_000_000, max: 5_000_000 })
    .map((n) => `${Math.trunc(n / 100)}.${`${n % 100}`.padStart(2, '0')}`)
  const pay = (pesos: bigint, units: bigint, uf: string, debt = { quantity: 0n, cost: 0n }) => {
    const fx = quote('CLF', uf)
    const context = contextOf({ mortgage: debt }, { officialQuotes: [fx] })
    return buildOperation(transfer('debt_payment', ['bank', pesos], ['mortgage', units], [fx]), context)
  }
  const roundingOf = (postings: Parameters<typeof systemOf>[0]) =>
    systemOf(postings, 'rounding_gain') + systemOf(postings, 'rounding_loss')
  /** UF más cercana calculada sin el código del motor: se busca el mínimo entre los vecinos, y el empate va hacia arriba. */
  const nearest = (pesos: bigint, uf: string) => {
    const scaled = BigInt(uf.replace('.', ''))
    const target = pesos * 1_000_000n
    const floor = target / scaled
    return 2n * (target - floor * scaled) >= scaled ? floor + 1n : floor
  }

  it('resuelve la cantidad más cercana, dentro de la cota, y rechaza las vecinas', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 1_000n, max: 10n ** 12n }), rate, (pesos, uf) => {
        const units = nearest(pesos, uf)
        const { draft } = expectOk(pay(pesos, units, uf))
        const rounding = roundingOf(draft.postings)
        // Nunca más que media unidad de UF y medio peso.
        const scaled = BigInt(uf.replace('.', ''))
        expect(2n * (rounding < 0n ? -rounding : rounding) * 1_000_000n <= scaled + 1_000_000n).toBe(true)
        for (const other of [units - 1n, units + 1n]) expect(codeOf(pay(pesos, other, uf))).toBe('review_required')
      }),
      { numRuns: 1000 },
    )
  })

  it('con cualquier valor de la UF, acepta solo la cantidad más cercana aunque otra coincida en pesos', () => {
    const anyRate = fc
      .integer({ min: 1, max: 2_000_000 })
      .map((n) => `${Math.trunc(n / 100)}.${`${n % 100}`.padStart(2, '0')}`)
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 1_000n }), anyRate, (pesos, uf) => {
        const units = nearest(pesos, uf)
        for (const declared of [units - 1n, units, units + 1n].filter((n) => n > 0n)) {
          expect(codeOf(pay(pesos, declared, uf))).toBe(declared === units ? 'ok' : 'review_required')
        }
      }),
      { numRuns: 1000 },
    )
  })

  it('en pagos parciales hasta liquidar, la deuda queda en cero y todo lo pagado se explica', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.bigInt({ min: 5_000n, max: 5_000_000n }), rate), { minLength: 1, maxLength: 12 }),
        rate,
        (payments, bought) => {
          const total = payments.reduce((sum, [pesos, uf]) => sum + nearest(pesos, uf), 0n)
          const fx = quote('CLF', bought)
          const context = contextOf({}, { officialQuotes: [fx] })
          const entries = [confirm(expectOk(buildOperation(single('expense', 'mortgage', total, [fx]), context)).draft)]
          const debtCost = -bookOf(entries[0]?.postings ?? [], 'mortgage')
          for (const [pesos, uf] of payments) {
            const debt = expectOk(balancesOf(entries, 'CLP')).accounts.get(idOf('mortgage'))
            entries.push(confirm(expectOk(pay(pesos, nearest(pesos, uf), uf, debt)).draft, entries.length + 1))
          }
          const balances = expectOk(balancesOf(entries, 'CLP'))
          expect(balances.accounts.get(idOf('mortgage'))).toEqual({ quantity: 0n, cost: 0n })
          const result = expectOk(resultOf(balances, 'CLP'))
          const spent = payments.reduce((sum, [pesos]) => sum + pesos, 0n)
          expect(spent).toBe(debtCost - knownMinor(result.ufRealized) - knownMinor(result.ufRounding))
          expect(knownMinor(result.fxRealized)).toBe(0n)
          expect(knownMinor(result.expense)).toBe(debtCost)
        },
      ),
      { numRuns: 500 },
    )
  })

  it('el redondeo se conoce aunque el costo de la deuda sea desconocido', () => {
    const fx = quote('CLF', '39000.55')
    const context = contextOf({ mortgage: null }, { officialQuotes: [fx] })
    const { draft } = expectOk(
      buildOperation(transfer('debt_payment', ['bank', 1_000_000n], ['mortgage', 256_407n], [fx]), context),
    )
    const result = expectOk(resultOf(expectOk(balancesOf([draft], 'CLP')), 'CLP'))
    expect(result.ufRealized.state).toBe('unknown')
    expect(knownMinor(result.ufRounding)).toBe(1n)
  })

  it('solo se resuelve en pagos de deuda: otros traspasos entre pesos y UF siguen en revisión', () => {
    const fx = quote('CLF', '39000.55')
    const context = contextOf({}, { officialQuotes: [fx] })
    const deposit = context.accounts.get(idOf('mortgage'))
    if (deposit === undefined) throw new Error('falta la cuenta')
    const accounts = new Map([...context.accounts, [idOf('mortgage'), { ...deposit, class: 'asset' as const }]])
    const operation = transfer('own_transfer', ['bank', 1_000_000n], ['mortgage', 256_407n], [fx])
    expect(codeOf(buildOperation(operation, { ...context, accounts }))).toBe('review_required')
  })
})

describe('cotizaciones que respaldan un asiento', () => {
  const entryOf = (name: string) => {
    const found = FINANCIAL_CASES.find((c) => c.name === name)
    if (found === undefined) throw new Error(`falta el caso compartido: ${name}`)
    return confirm(expectOk(buildOperation(found.operation, operationContext(found.basis))).draft)
  }

  it('conserva fecha y procedencia, y distingue la de referencia de la actual', () => {
    const weekend = entryOf('el dólar observado del viernes vale el domingo')
    expect(appliedQuotes(weekend, weekend)).toMatchObject([
      { role: 'reference', quote: { date: '2026-01-16', source: 'official', provider: 'bcch_fx' } },
    ])
    const sameDay = entryOf('la oficial tiene prioridad sobre una tasa sin documentar')
    expect(appliedQuotes(sameDay, sameDay)).toMatchObject([{ role: 'current', quote: { source: 'official' } }])
  })

  it('una por moneda, sin repetir, y ninguna si no hubo conversión', () => {
    const exchange = entryOf('transferencia entre dos monedas extranjeras')
    expect(appliedQuotes(exchange, exchange).map(({ quote: fx }) => fx.base)).toEqual(['USD', 'EUR'])
    for (const name of ['compra con débito', 'transferencia propia en dólares, al costo histórico']) {
      expect(appliedQuotes(entryOf(name), entryOf(name))).toEqual([])
    }
  })

  it('una reversión posterior no convierte en referencia la cotización del hecho original', () => {
    const payment = entryOf('pago en UF con equivalente exacto')
    const reverse = expectOk(
      buildReversal(
        payment,
        { reversedOn: '2026-02-01', reason: 'Corrección sintética' },
        {
          accounts: contextOf({ mortgage: { quantity: 256_407n, cost: 1_000_001n } }).accounts,
          hasActiveRefunds: false,
        },
      ),
    )
    expect(appliedQuotes(reverse, payment)).toMatchObject([{ role: 'current', quote: { date: '2026-01-15' } }])
  })
})
