import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  type AccountId,
  type FxQuote,
  money,
  type OverviewBasis,
  type RecordOperation,
  SYSTEM_ACCOUNT_ROLES,
} from '@/contracts'
import {
  clpSingle,
  createCategory,
  createDatabase,
  manual,
  openAccount,
  post,
  quote,
  refund,
  single,
  type TestDatabase,
  transfer,
  unwrap,
  user,
} from './harness'

const ANA = user('auth-ana')
let db: TestDatabase
let ledger: ReturnType<TestDatabase['ledger']>
let today: string
let yesterday: string
let previousMonth: string
let bank: AccountId
beforeAll(async () => {
  db = await createDatabase()
  await db.provision('auth-ana')
  ledger = db.ledger(ANA)
  // La base decide qué día es hoy en Santiago: las pruebas no dependen de la zona del equipo.
  const { rows } = await db.admin.query(`
    with now as (select (now() at time zone 'America/Santiago')::date as today)
    select today::text, greatest(today - 1, date_trunc('month', today)::date)::text as yesterday,
      (date_trunc('month', today)::date - 1)::text as previous from now`)
  ;({ today, yesterday, previous: previousMonth } = rows[0])
  bank = await openAccount(ledger, 'checking', 'CLP')
})
afterAll(() => db.drop())

const clp = (minor: bigint) => money('CLP', minor)
const usd = (minor: bigint) => money('USD', minor)
const on = (date: string, operation: RecordOperation): RecordOperation => ({
  ...operation,
  occurredOn: date,
  postedOn: date,
  fxQuotes: operation.fxQuotes.map((fx) => ({ ...fx, date })),
})
const record = async (operation: RecordOperation) => unwrap(await post(ledger, operation)).entryId
const basis = async () => unwrap(await ledger.overviewBasis())

describe('detalle', () => {
  it('una cuenta trae el mismo resumen que la lista', async () => {
    const dollars = await openAccount(ledger, 'savings', 'USD', false)
    const listed = unwrap(await ledger.accounts())
    for (const id of [bank, dollars])
      expect(unwrap(await ledger.account(id))).toEqual({
        account: listed.find((account) => account.id === id),
        openedOn: '2026-01-01',
        closedOn: null,
        openingKnown: id === bank,
      })
    const { rows } = await db.admin.query(`select id from public.accounts where system_role = 'income'`)
    expect(await ledger.account(rows[0].id)).toMatchObject({ error: { code: 'not_found' } })
  })

  it('un asiento trae su clasificación vigente y lo devuelto, solo si es un gasto', async () => {
    const home = await createCategory(ledger, 'Casa')
    const entryId = await record(clpSingle('expense', bank, 1_000n))
    const zero = { amount: clp(0n), book: clp(0n), otherBook: clp(0n) }
    const entry = async () => unwrap(await ledger.entry(entryId))
    expect(unwrap(await ledger.entryDetail(entryId))).toEqual({
      ...{ entry: await entry(), splits: [], refunded: zero, evidence: [] },
    })
    const splits = [{ categoryId: home, amount: clp(1_000n) }]
    unwrap(await ledger.classify({ idempotency: manual(), entryId, splits }))
    const back = await record(refund(bank, clp(400n), entryId))
    expect(unwrap(await ledger.entryDetail(entryId))).toEqual({
      entry: await entry(),
      splits,
      refunded: { ...zero, amount: clp(400n), book: clp(400n) },
      evidence: [],
    })
    expect(unwrap(await ledger.entryDetail(back))).toMatchObject({ splits: [], refunded: null })
    unwrap(await ledger.classify({ idempotency: manual(), entryId, splits: [] }))
    expect(unwrap(await ledger.entryDetail(entryId)).splits).toEqual([])
  })
})

it('las cotizaciones de una fecha son las mismas que recibe una operación', async () => {
  const official = (changes: Partial<FxQuote>): FxQuote => ({
    ...{ base: 'USD', quote: 'CLP', rate: '950.12', date: '2026-01-16', source: 'official' },
    ...{ reference: 'Publicación sintética', provider: 'bcch_fx' },
    ...changes,
  })
  const friday = official({})
  const uf = official({ base: 'CLF', rate: '39000.5', provider: 'sii_uf' })
  await db.publish(friday)
  await db.publish(uf)
  const at = async (quotesOn: string) => unwrap(await ledger.quoteBasis({ quotesOn }))
  expect(await at('2026-01-16')).toEqual({ bookUnit: 'CLP', officialQuotes: [uf, friday] })
  // El sábado vale el dólar del viernes; la UF exige la del día.
  expect(await at('2026-01-17')).toEqual({ bookUnit: 'CLP', officialQuotes: [friday] })
  expect(await at('2026-01-19')).toEqual({ bookUnit: 'CLP', officialQuotes: [] })
  const operation = await ledger.operationBasis({ accountIds: [bank], quotesOn: '2026-01-17', relatedEntryId: null })
  expect(unwrap(operation).officialQuotes).toEqual([friday])
  for (const request of [{}, { quotesOn: null }, { quotesOn: 'x' }])
    expect((await db.rpc(ANA).rpc('quote_basis', { request })).error).not.toBeNull()
})

describe('base del resumen', () => {
  it('sin cuentas entrega las sumas en cero y ninguna posición', async () => {
    await db.provision('auth-vacia')
    const empty = unwrap(await db.ledger(user('auth-vacia')).overviewBasis())
    expect(empty).toMatchObject({ today, bookUnit: 'CLP', accounts: [], reviewCount: 0 })
    expect(empty.month).toEqual({
      from: `${today.slice(0, 7)}-01`,
      to: today,
      system: Object.fromEntries(SYSTEM_ACCOUNT_ROLES.map((role) => [role, clp(0n)])),
      unmeasuredFx: [],
      unmeasuredUf: [],
    })
  })

  it('las posiciones son las que usa el motor, también las de cuentas cerradas', async () => {
    const closed = await openAccount(ledger, 'cash', 'CLP')
    unwrap(await ledger.closeAccount({ idempotency: manual(), accountId: closed, closedOn: today }))
    const { accounts } = await basis()
    expect(accounts.find(({ accountId }) => accountId === closed)?.status).toBe('closed')
    for (const position of accounts) {
      const query = { accountIds: [position.accountId], quotesOn: today, relatedEntryId: null }
      expect(unwrap(await ledger.operationBasis(query)).accounts).toEqual([position])
    }
  })

  it('suma el mes por fecha del hecho, con la reversión en la suya', async () => {
    const before = (await basis()).month.system
    const moved = async () => {
      const { system } = (await basis()).month
      return Object.fromEntries(
        SYSTEM_ACCOUNT_ROLES.map((role) => [role, BigInt(system[role].minor) - BigInt(before[role].minor)]).filter(
          ([, change]) => change !== 0n,
        ),
      )
    }
    await record(on(today, clpSingle('income', bank, 900_000n)))
    const old = await record(on(previousMonth, clpSingle('expense', bank, 7_000n)))
    expect(await moved()).toEqual({ income: -900_000n })
    const spent = await record(on(yesterday, clpSingle('expense', bank, 20_000n)))
    expect(await moved()).toEqual({ income: -900_000n, expense: 20_000n })
    const reverse = async (entryId: typeof spent) =>
      unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: today, reason: 'Error' }))
    await reverse(spent)
    expect(await moved()).toEqual({ income: -900_000n })
    // El gasto es del mes anterior y su corrección, de este.
    await reverse(old)
    expect(await moved()).toEqual({ income: -900_000n, expense: -7_000n })
  })

  it('informa la cobertura desconocida, salvo que el asiento y su reversión estén en el período', async () => {
    const unknown = await openAccount(ledger, 'savings', 'USD', false)
    const coverage = async () => (await basis()).month.unmeasuredFx
    const buy = (date: string) =>
      record(on(date, transfer('own_transfer', [bank, clp(9_000n)], [unknown, usd(1_000n)], [quote('USD', '900')])))
    const reverse = async (entryId: Awaited<ReturnType<typeof buy>>) =>
      unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: today, reason: 'Error' }))
    const old = await buy(previousMonth)
    expect(await coverage()).toEqual([])
    const entryId = await buy(today)
    await buy(today).then(reverse)
    expect(await coverage()).toEqual([unknown])
    await reverse(entryId)
    expect(await coverage()).toEqual([])
    await reverse(old)
    expect(await coverage()).toEqual([unknown])
  })

  it('un agregado mayor que una partida se entrega completo', async () => {
    const subject = 'auth-agregado'
    await db.provision(subject)
    const own = db.ledger(user(subject))
    const limit = 2n ** 63n - 1n
    for (let i = 0; i < 2; i++) {
      const account = await openAccount(own, 'checking', 'CLP')
      unwrap(await post(own, on(today, single('income', account, clp(limit)))))
    }
    expect(unwrap(await own.overviewBasis()).month.system.income.minor).toBe(String(-2n * limit))
  })
})

describe('evolución mensual', () => {
  const opened = async (own: typeof ledger, openedOn: string) =>
    unwrap(
      await own.openAccount({
        idempotency: manual(),
        account: { name: 'Cuenta', institution: null, productKind: 'checking', unit: 'CLP', openedOn },
        opening: null,
        openingKnown: true,
      }),
    ).accountId
  const read = async (subject: string, months: number) => {
    const { data, error } = await db.rpc(user(subject)).rpc('trend_basis', { request: { months } })
    if (error !== null) throw new Error(error.message)
    return data as Pick<OverviewBasis, 'bookUnit'> & { months: OverviewBasis['month'][] }
  }

  it('va del mes de la primera apertura a hoy, con los mismos totales del resumen', async () => {
    const subject = 'auth-evolucion'
    await db.provision(subject)
    const own = db.ledger(user(subject))
    expect(await read(subject, 24)).toEqual({ bookUnit: 'CLP', months: [] })

    // Cada mes con su primer día, su día 10 y el último que se informa.
    const { rows } = await db.admin.query(
      `select first::text as "from", (first + 9)::text as middle,
         least((first + interval '1 month')::date - 1, $1::date)::text as "to"
       from (select (date_trunc('month', $1::date) - make_interval(months => back))::date as first
         from generate_series(3, 0, -1) back) month order by first`,
      [today],
    )
    const [first, second, third, current] = rows
    // La segunda cuenta es más antigua que la primera.
    const recent = await opened(own, third.middle)
    const account = await opened(own, first.middle)
    const spend = async (date: string, minor: bigint) =>
      unwrap(await post(own, on(date, clpSingle('expense', account, minor)))).entryId
    await spend(first.to, 100n)
    await spend(second.from, 20n)
    const mistaken = await spend(second.to, 3n)
    unwrap(await post(own, on(current.from, clpSingle('income', recent, 5_000n))))
    unwrap(await own.reverse({ idempotency: manual(), entryId: mistaken, reversedOn: current.from, reason: 'Error' }))

    const all = (await read(subject, 24)).months
    expect(all.map(({ from, to }) => ({ from, to }))).toEqual(rows.map(({ from, to }) => ({ from, to })))
    expect(all.map(({ system }) => [system.income.minor, system.expense.minor])).toEqual([
      ['0', '100'],
      ['0', '23'],
      ['0', '0'],
      ['-5000', '-3'],
    ])
    expect(all.at(-1)).toEqual(unwrap(await own.overviewBasis()).month)
    expect((await read(subject, 2)).months).toEqual(all.slice(-2))
    expect((await read(subject, 1)).months).toEqual(all.slice(-1))
  })

  it('admite de 1 a 24 meses', async () => {
    for (const request of [{}, { months: 0 }, { months: 25 }, { months: 1.5 }, { months: '3' }, { months: null }])
      expect((await db.rpc(ANA).rpc('trend_basis', { request })).error?.message).toBe('invalid_input')
  })
})
