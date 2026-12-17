import { randomUUID } from 'node:crypto'
import fc from 'fast-check'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  type AccountId,
  type AccountPosition,
  AccountSummarySchema,
  type EntryId,
  type FxQuote,
  type JournalEntry,
  type Money,
  money,
  type OperationBasis,
  type OperationDraft,
  type Posting,
  PRODUCT_CLASS,
  type RecordOperation,
  type SystemAccountRole,
  type UnitCode,
} from '@/contracts'
import { appliedQuotes, buildOperation, buildReversal, operationContext, valuate } from '@/domain/ledger'
import { allocate, convert, divideRounded } from '@/domain/money'
import { FINANCIAL_CASES, FORGED_CASES, FORGED_LOAN_CASES, LOAN_CASES } from '../../cases/financial'
import { ACCOUNTS } from '../../cases/operations'
import { ROUNDING } from '../../cases/rounding'
import {
  asSession,
  basisQuery,
  clpSingle,
  createDatabase,
  manual,
  openAccount,
  post,
  prepare,
  quote,
  rawRequest,
  refund,
  single,
  type TestDatabase,
  transfer,
  translator,
  UF,
  unwrap,
  user,
} from './harness'

/**
 * El motor y PostgreSQL implementan las mismas reglas por separado. Aquí se comprueba que coinciden en los dos sentidos:
 * lo que construye el motor, la base lo acepta; lo que el motor rechaza, la base también, con el mismo código.
 */
let db: TestDatabase
let runs = 0
let subject: string
let ledger: ReturnType<TestDatabase['ledger']>
const DAYS = Array.from({ length: 12 }, (_, i) => `2026-01-${String(i + 9).padStart(2, '0')}`)
const PUBLISHED = { source: 'official', provider: 'bcch_fx', reference: 'Publicación sintética' } as const
const EURO_FRIDAY = { ...quote('EUR', '1003.25'), ...PUBLISHED, date: '2026-01-16' }
beforeAll(async () => {
  db = await createDatabase()
  for (const [i, date] of DAYS.entries()) {
    // Bajo 10.000 pesos, varias cantidades de UF dan los mismos pesos y solo una es la más cercana.
    const whole = i % 2 === 0 ? 1_500 + i * 200 : 39_000 + i * 37
    await db.publish({ ...UF, date, rate: `${whole}.${10 + i}` })
    // El Banco Central no publica sábados ni domingos: 10, 11, 17 y 18 de enero.
    if ([10, 11, 17, 18].includes(i + 9)) continue
    await db.publish({ ...quote('USD', `${880 + i * 7}.5`), ...PUBLISHED, date })
  }
  await db.publish(EURO_FRIDAY)
})
const reset = async () => {
  subject = process.env.SALDO_TEST_PROVIDER === 'supabase' ? randomUUID() : `motor-${++runs}`
  await db.provision(subject)
  ledger = db.ledger(user(subject))
}
beforeEach(reset)
afterAll(() => db.drop())

const submit = async (request: unknown) =>
  (await db.rpc(user(subject)).rpc('post_journal_entry', { request })).error?.message ?? 'ok'

it.each(ROUNDING)('redondeo: $num / $den', async ({ num, den, expected }) => {
  const { rows } = await db.admin.query('select private.divide_rounded($1, $2)::text as result', [`${num}`, `${den}`])
  expect(BigInt(rows[0].result)).toBe(expected)
})

it('un total se reparte igual que en el dominio', async () => {
  const weights = fc.array(fc.bigInt({ min: 1n, max: 10n ** 18n }), { minLength: 1, maxLength: 3 })
  const total = fc.bigInt({ min: -(10n ** 18n), max: 10n ** 18n })
  await fc.assert(
    fc.asyncProperty(fc.oneof(total, fc.bigInt({ min: 0n, max: 9n })), weights, async (amount, parts) => {
      const { rows } = await db.admin.query('select private.allocate($1, $2::numeric[])::text[] as parts', [
        `${amount}`,
        parts.map(String),
      ])
      expect(rows[0].parts.map(BigInt)).toEqual(allocate(amount, parts))
    }),
    { numRuns: 200 },
  )
})

describe('casos financieros compartidos', () => {
  const sumOf = (entry: JournalEntry, ...roles: SystemAccountRole[]) =>
    entry.postings
      .filter(({ account }) => account.kind === 'system' && roles.includes(account.role))
      .reduce((sum, { bookAmount }) => sum + BigInt(bookAmount.minor), 0n)

  /**
   * Deja la cuenta del caso con su cantidad y su costo, solo con operaciones válidas. Un costo que ninguna secuencia
   * alcanza con esa cantidad solo aparece en casos que se rechazan por rango: basta con llegar al mismo límite.
   */
  async function seed(id: AccountId, { unit, quantity, cost }: AccountPosition) {
    let [held, book] = [BigInt(quantity.minor), BigInt(cost.minor)]
    const add = async (amount: bigint, fx: FxQuote[] = []) => {
      if (amount === 0n) return
      const minor = amount < 0n ? -amount : amount
      const operation = single(amount < 0n ? 'expense' : 'income', id, money(unit, minor), fx)
      unwrap(await post(ledger, { ...operation, occurredOn: fx[0]?.date ?? operation.occurredOn }))
    }
    if (held === 0n) return
    if (unit === 'CLP') return add(held)
    if (held > 0n && book / held > 10n ** 9n) held = 10n ** 10n
    const decimals = 10n ** 8n
    const factor = decimals * 10n ** BigInt(quantity.scale)
    const sign = held < 0n ? -1n : 1n
    const digits = `${divideRounded(sign * book * factor, sign * held)}`.padStart(9, '0')
    const rate = `${digits.slice(0, -8)}.${digits.slice(-8)}`
    if (BigInt(digits) > 0n && divideRounded(BigInt(digits) * held, factor) === book) {
      const fx = unit === 'CLF' ? { ...UF, date: '2026-01-02', rate } : quote(unit, rate)
      if (fx.source === 'official') await db.publish(fx)
      return add(held, [fx])
    }
    // A 100 pesos por dólar, cada centavo cuesta un peso. El resto entra a una tasa que redondea a cero.
    await add(book, [quote(unit, '100')])
    await add(held - book, [quote(unit, '0.000000000001')])
  }

  /** Crea en la base las cuentas, los saldos y el gasto original que el caso da por leídos. */
  async function prepareCase({
    operation: shared,
    basis: given,
  }: {
    operation: RecordOperation
    basis: OperationBasis
  }) {
    const { ids, apply } = translator()
    for (const account of given.accounts) {
      const id = await openAccount(ledger, account.productKind, account.unit, account.openingKnown)
      ids.set(account.accountId, id)
      if (account.openingKnown) await seed(id, account)
    }
    if (given.refundOf !== null) {
      const [spent] = given.refundOf.entry.postings as [Posting]
      const on = await openAccount(ledger, 'savings', spent.amount.unit)
      const purchase = single(
        'expense',
        on,
        money(spent.amount.unit, -BigInt(spent.amount.minor)),
        spent.fx === null ? [] : [spent.fx],
      )
      ids.set(given.refundOf.entry.id, unwrap(await post(ledger, purchase)).entryId)
    }
    for (const fx of given.officialQuotes ?? []) await db.publish(fx)
    const operation = { ...apply(shared), idempotency: manual() }
    return { operation, apply, basis: unwrap(await ledger.operationBasis(basisQuery(operation))) }
  }

  it.each([...FINANCIAL_CASES, ...LOAN_CASES])('$name', async (example) => {
    const { operation, apply, basis } = await prepareCase(example)
    const { expected } = example
    if (expected.code !== 'ok') {
      expect(await submit(rawRequest(operation, basis))).toBe(expected.code)
      expect((await prepare(ledger, operation)).ok).toBe(false)
      return
    }
    for (const { accountId, quantity, cost } of apply(example.basis.accounts)) {
      expect(basis.accounts.find((read) => read.accountId === accountId)).toMatchObject({ quantity, cost })
    }
    const entry = unwrap(await ledger.entry(unwrap(await post(ledger, operation)).entryId))
    if ('draft' in expected) expect(entry.postings).toEqual(apply(expected.draft?.postings))
    if (expected.expense !== undefined) expect(sumOf(entry, 'expense')).toBe(expected.expense)
    if (expected.fx !== undefined) expect(-sumOf(entry, 'fx_gain', 'fx_loss')).toBe(expected.fx)
    if (expected.uf !== undefined) expect(-sumOf(entry, 'uf_gain', 'uf_loss')).toBe(expected.uf)
    if (expected.rounding !== undefined) expect(-sumOf(entry, 'rounding_gain', 'rounding_loss')).toBe(expected.rounding)
    if (expected.costOut !== undefined) expect(BigInt(entry.postings[0]?.bookAmount.minor ?? 0)).toBe(expected.costOut)
    if (expected.unmeasured) expect(entry.unmeasuredFx).toHaveLength(1)
  })

  it.each([...FORGED_CASES, ...FORGED_LOAN_CASES])('rechaza $name', async (example) => {
    // La cuenta ajena a la intención también existe: el rechazo no se debe a que falte.
    const card = await openAccount(ledger, 'credit_card', 'CLP')
    const { operation, apply } = await prepareCase(example)
    const request = unwrap(await prepare(ledger, operation))
    const altered = JSON.stringify(apply(example.forge(request.draft))).replaceAll(ACCOUNTS.card.id, card)
    expect(JSON.parse(altered)).not.toEqual(request.draft)
    expect(await submit({ ...request, draft: JSON.parse(altered) })).toBe('invalid_input')
    expect(await submit(request)).toBe('ok')
  })
})

const ASSETS = [
  ['checking', 'CLP'],
  ['checking', 'USD'],
  ['savings', 'USD'],
  ['checking', 'EUR'],
  ['investment', 'CLF'],
] as const
const DEBTS = [
  ['credit_card', 'CLP'],
  ['credit_card', 'USD'],
  ['mortgage', 'CLF'],
  ['consumer_loan', 'CLP'],
  ['personal_loan', 'USD'],
] as const
const rate = fc
  .integer({ min: 80_000, max: 120_000 })
  .map((n) => `${Math.trunc(n / 100)}.${String(n % 100).padStart(2, '0')}`)
// Importes repetidos, para que los saldos también lleguen exactamente a cero.
const minor = fc.oneof(fc.constantFrom(100n, 200n, 300n), fc.bigInt({ min: 1n, max: 5_000_000n }))
const often = (value: boolean) => fc.boolean().chain((rare) => (rare ? fc.boolean() : fc.constant(value)))
const step = fc.record({
  type: fc.constantFrom('expense', 'income', 'own_transfer', 'debt_payment', 'refund', 'reversal'),
  day: fc.constantFrom(...DAYS),
  from: fc.nat(),
  to: fc.nat(),
  pick: fc.nat(),
  amount: minor,
  second: minor,
  fee: fc.oneof(fc.constant(0n), minor),
  rates: fc.tuple(rate, rate),
  official: fc.boolean(),
  // Con poca frecuencia: evidencia ausente, fecha o clase de cuenta equivocadas.
  evidence: often(true),
  dated: often(true),
  proper: often(true),
  // Pago en pesos de una deuda en UF por la cantidad más cercana, o a una diezmilésima de ella.
  uf: fc.constantFrom<bigint | null>(null, 0n, 0n, 1n, -1n),
  documented: fc.boolean(),
  // Milésimas del pago que son interés, comisiones y seguros. El resto es capital.
  charges: fc.option(fc.array(fc.integer({ min: 0, max: 350 }), { minLength: 3, maxLength: 3 })),
  forge: fc.nat(),
})

/** Altera un asiento correcto sin descuadrarlo, como haría un cliente con un error o con malas intenciones. */
function forged(draft: OperationDraft, seed: number): OperationDraft {
  const postings = structuredClone(draft.postings)
  const at = (index: number) => postings[index % postings.length] as Posting
  const shift = (posting: Posting, by: bigint) => {
    const add = (value: Money) => money(value.unit, BigInt(value.minor) + by)
    if (posting.amount.unit === posting.bookAmount.unit) posting.amount = add(posting.amount)
    posting.bookAmount = add(posting.bookAmount)
  }
  switch (seed % 5) {
    case 0:
      shift(at(seed), 1n)
      shift(at(seed + 1), -1n)
      return { ...draft, postings }
    case 1:
      return { ...draft, postings: [...postings.slice(1), at(0)] }
    case 2: {
      const extra = clpPosting('fx_gain', -7n)
      return { ...draft, postings: [...postings, extra, clpPosting('expense', 7n)] }
    }
    case 3: {
      for (const posting of postings) {
        posting.amount = money(posting.amount.unit, -BigInt(posting.amount.minor))
        posting.bookAmount = money('CLP', -BigInt(posting.bookAmount.minor))
      }
      return { ...draft, postings }
    }
    default: {
      const account = postings.find((p) => p.account.kind === 'account')?.account
      const id = (account as { id: AccountId }).id
      return { ...draft, unmeasuredFx: draft.unmeasuredFx.length > 0 ? [] : [id] }
    }
  }
}
const flip = (value: Money, sign: bigint) => money(value.unit, sign * BigInt(value.minor))
const clpPosting = (role: SystemAccountRole, value: bigint): Posting => ({
  account: { kind: 'system', role },
  amount: money('CLP', value),
  bookAmount: money('CLP', value),
  fx: null,
})

it('el motor y la base deciden lo mismo en cualquier secuencia', { timeout: 600_000 }, async () => {
  const tally: Record<string, number> = {}
  const count = (result: string) => {
    tally[result] = (tally[result] ?? 0) + 1
  }
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 5, maxLength: 25 }), fc.nat(), async (steps, unknown) => {
      await reset()
      type Opened = { id: AccountId; unit: UnitCode; kind: string }
      const opened: Opened[] = []
      // Una de cada secuencia parte con una apertura desconocida.
      for (const [i, [kind, unit]] of [...ASSETS, ...DEBTS].entries()) {
        opened.push({ id: await openAccount(ledger, kind, unit, i !== unknown % 12), unit, kind })
      }
      const [assets, debts] = [opened.slice(0, ASSETS.length), opened.slice(ASSETS.length)]
      const entries: { id: EntryId; expense: Opened | null }[] = []
      const at = <T>(list: readonly T[], index: number) => list[index % list.length] as T

      for (const s of steps) {
        if (s.type === 'reversal') {
          if (entries.length === 0) continue
          const { id } = at(entries, s.pick)
          const entry = unwrap(await ledger.entry(id))
          const accountIds = [
            ...new Set(entry.postings.flatMap(({ account: a }) => (a.kind === 'account' ? [a.id] : []))),
          ]
          const relatedEntryId = entry.kind === 'expense' ? id : null
          const basis = unwrap(await ledger.operationBasis({ accountIds, quotesOn: s.day, relatedEntryId }))
          const expected = buildReversal(
            entry,
            { reversedOn: s.day, reason: 'Corrección' },
            {
              accounts: operationContext({ ...basis, refundOf: null }).accounts,
              hasActiveRefunds: (basis.refundOf?.refunded.amount.minor ?? '0') !== '0',
            },
          )
          const result = await ledger.reverse({
            idempotency: manual(),
            entryId: id,
            reversedOn: s.day,
            reason: 'Corrección',
          })
          count(`reversión ${expected.ok ? 'ok' : expected.error.code}`)
          if (!expected.ok) {
            expect(result).toMatchObject({ ok: false, error: { code: expected.error.code } })
            continue
          }
          const reversal = unwrap(await ledger.entry(unwrap(result).entryId))
          const { postings, unmeasuredFx, unmeasuredUf } = expected.value
          expect(reversal).toMatchObject({ unmeasuredFx, unmeasuredUf })
          expect(reversal.postings).toEqual(postings)
          entries.push({ id: reversal.id, expense: null })
          continue
        }

        const published = unwrap(
          await ledger.operationBasis({ accountIds: [at(assets, 0).id], quotesOn: s.day, relatedEntryId: null }),
        ).officialQuotes
        const own = (base: UnitCode, value: string) => ({
          ...quote(base, value),
          date: s.dated ? s.day : '2026-01-08',
        })
        const quotes = [
          ...(published ?? []).filter(({ base }) => base === 'CLF' || (base === 'USD' && s.official)),
          ...(s.official ? [] : [own('USD', s.rates[0])]),
          s.official && s.day >= EURO_FRIDAY.date ? EURO_FRIDAY : own('EUR', s.rates[1]),
          ...(s.documented ? [{ ...own('USD', s.rates[1]), reference: 'Comprobante sintético' }] : []),
          ...(s.forge % 11 === 0 ? [own('EUR', s.rates[0])] : []),
        ]
        // La mitad de los pagos de deuda va de pesos a UF, para que el redondeo aparezca en toda corrida.
        const paysUf = s.type === 'debt_payment' && s.proper && s.pick % 2 === 0
        const from = paysUf ? at(assets, 0) : at(assets, s.from)
        let operation: RecordOperation
        let spentOn: Opened | null = null
        let charged = false
        if (s.type === 'expense' || s.type === 'income') {
          const on = at(opened, s.to)
          if (s.type === 'expense') spentOn = on
          operation = single(s.type, on.id, money(on.unit, s.amount), quotes)
        } else if (s.type === 'refund') {
          const purchases = entries.filter(({ expense }) => expense !== null)
          if (purchases.length === 0) continue
          const purchase = at(purchases, s.pick)
          const spent = purchase.expense as Opened
          // A veces se recibe en otra cuenta y otra unidad, por una porción distinta de lo liquidado.
          const on = s.to % 3 === 0 ? from : spent
          const portion = money(spent.unit, on.unit === spent.unit && s.evidence ? s.amount : s.second)
          const evidence = s.evidence || s.to % 2 === 0 ? portion : null
          operation = refund(on.id, money(on.unit, s.amount), purchase.id, quotes, evidence)
        } else {
          const to = paysUf ? at(debts, 2) : at(s.proper === (s.type === 'own_transfer') ? assets : debts, s.to)
          let into = from.unit === to.unit && s.evidence ? s.amount : s.second
          const uf = quotes.find(({ base }) => base === 'CLF')
          const shift = paysUf ? (s.uf ?? 1n) : s.uf
          if (uf !== undefined && shift !== null && from.unit === 'CLP' && to.unit === 'CLF') {
            const nearest = divideRounded(s.amount * 10n ** 6n, BigInt(uf.rate.replace('.', ''))) + shift
            if (nearest > 0n) into = nearest
            if (shift !== 0n && convert(money('CLF', into), uf).minor === `${s.amount}`) count('uf no más cercana')
          }
          const fee = s.fee === 0n ? null : money(from.unit, s.fee)
          operation = transfer(
            s.type,
            [from.id, money(from.unit, s.amount)],
            [to.id, money(to.unit, into)],
            quotes,
            fee,
          )
          if (from.id === to.id) continue
          // El interés de una tarjeta y los cargos en otra unidad se rechazan: aparecen, pero poco.
          if (
            operation.type === 'debt_payment' &&
            s.charges !== null &&
            (to.kind !== 'credit_card' || s.forge % 5 === 0)
          ) {
            const unit = s.forge % 13 === 0 ? 'EUR' : to.unit
            const parts = s.charges.map((share) => (into * BigInt(share)) / 1_000n)
            const [interest, fees, insurance] = parts.map((part) => (part === 0n ? null : money(unit, part)))
            const principal = into - parts.reduce((sum, part) => sum + part, 0n)
            if (interest && principal > 0n) {
              const charges = { interest, fees: fees ?? null, insurance: insurance ?? null }
              operation = { ...operation, amountIn: money(to.unit, principal), charges }
              charged = true
            }
          }
        }
        operation = { ...operation, occurredOn: s.day }

        const basis = unwrap(await ledger.operationBasis(basisQuery(operation)))
        const built = buildOperation(operation, operationContext(basis))
        const raw = rawRequest(operation, basis)
        count(`${s.type} ${built.ok ? 'ok' : built.error.code}`)
        if (charged) count(`cuota ${built.ok ? 'ok' : built.error.code}`)
        const context = () => JSON.stringify({ operation, basis, built }, null, 1)
        if (!built.ok) {
          expect(await submit(raw), context()).toBe(built.error.code)
          continue
        }
        expect(await submit({ ...raw, draft: forged(built.value.draft, s.forge) }), context()).toBe('invalid_input')
        const { draft, basis: read } = built.value
        const result = await ledger.post({ idempotency: operation.idempotency, draft, basis: read })
        if (!result.ok) throw new Error(`${result.error.code}: ${context()}`)
        entries.push({ id: result.value.entryId, expense: spentOn })
      }

      // Lo que muestran las consultas también coincide con el dominio: cotizaciones usadas y saldos valorizados.
      const everything = { accountId: null, status: null, from: null, to: null, search: null, cursor: null, limit: 100 }
      const seen = new Map<EntryId, JournalEntry>()
      for (const { entryId, quotes } of unwrap(await ledger.movements(everything)).items) {
        if (entryId === null) throw new Error('movimiento sin asiento')
        const read = async (id: EntryId) => seen.get(id) ?? unwrap(await ledger.entry(id))
        const entry = await read(entryId)
        seen.set(entryId, entry)
        expect(quotes).toEqual(appliedQuotes(entry, entry.reverses === null ? entry : await read(entry.reverses)))
      }
      const today = steps[0]?.day as string
      const { rows } = await asSession(db.api, user(subject), () =>
        db.api.query('select private.accounts_on($1) as list', [today]),
      )
      for (const account of AccountSummarySchema.array().parse(rows[0].list)) {
        const query = { accountIds: [account.id], quotesOn: today, relatedEntryId: null }
        const { accounts, officialQuotes } = unwrap(await ledger.operationBasis(query))
        const [{ openingKnown, quantity, cost }] = accounts as [AccountPosition]
        const fx = officialQuotes?.find(({ base }) => base === account.unit) ?? null
        const position = openingKnown ? { quantity: BigInt(quantity.minor), cost: BigInt(cost.minor) } : null
        const sign = PRODUCT_CLASS[account.productKind] === 'liability' ? -1n : 1n
        const { value, quote: used } = unwrap(valuate(position, account.unit, 'CLP', fx, today, officialQuotes))
        const natural = value.state === 'unknown' ? value : { ...value, value: flip(value.value, sign) }
        expect(account).toMatchObject({ baseBalance: natural, baseQuote: used })
      }
    }),
    { numRuns: Number(process.env.SALDO_ENGINE_RUNS ?? 40) },
  )
  // La comparación solo vale si de verdad recorrió aceptaciones y rechazos de cada operación.
  for (const type of ['expense', 'income', 'own_transfer', 'debt_payment', 'cuota', 'refund', 'reversión']) {
    expect(tally[`${type} ok`], JSON.stringify(tally)).toBeGreaterThan(0)
  }
  const { rows } = await db.admin.query(
    `select count(*)::int as n from public.postings p join public.accounts a on a.id = p.account_id
     where a.system_role in ('rounding_gain', 'rounding_loss')`,
  )
  expect(rows[0].n).toBeGreaterThan(0)
  expect(tally['uf no más cercana'], JSON.stringify(tally)).toBeGreaterThan(0)
  expect(Object.keys(tally).filter((key) => !key.endsWith(' ok')).length).toBeGreaterThan(5)
})

it('la conversión exacta coincide con importes cercanos al límite', async () => {
  const bank = await openAccount(ledger, 'checking', 'CLP')
  const dollars = await openAccount(ledger, 'checking', 'USD')
  const big = 2n ** 63n - 1n
  unwrap(await post(ledger, clpSingle('income', bank, 1n)))
  await fc.assert(
    fc.asyncProperty(
      fc.bigInt({ min: 1n, max: big }),
      fc.constantFrom('0.5', '1.000000000001', '900.125', '0.000000000001', '99.999999999999'),
      async (amount, value) => {
        const operation = single('income', dollars, money('USD', amount), [quote('USD', value)])
        const basis = unwrap(await ledger.operationBasis(basisQuery(operation)))
        const built = buildOperation(operation, operationContext(basis))
        const request = built.ok
          ? { ...rawRequest(operation, basis), draft: built.value.draft }
          : rawRequest(operation, basis)
        expect(await submit(request)).toBe(built.ok ? 'ok' : built.error.code)
      },
    ),
    { numRuns: 60 },
  )
})
