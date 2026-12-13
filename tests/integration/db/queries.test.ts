import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  type AccountId,
  AccountSummarySchema,
  type CategoryId,
  type EntryId,
  type Movement,
  type MovementPage,
  type MovementQuery,
  money,
} from '@/contracts'
import {
  asSession,
  clpSingle,
  createDatabase,
  manual,
  openAccount,
  post,
  quote,
  single,
  type TestDatabase,
  transfer,
  UF,
  unwrap,
  user,
} from './harness'

const ANA = user('auth-ana')
let db: TestDatabase
let ledger: ReturnType<TestDatabase['ledger']>
let bank: AccountId
let card: AccountId
const entries: EntryId[] = []

const query = (changes: Partial<MovementQuery> = {}): MovementQuery => ({
  accountId: null,
  status: null,
  from: null,
  to: null,
  search: null,
  cursor: null,
  limit: 100,
  ...changes,
})
const search = async (changes: Partial<MovementQuery>) => unwrap(await ledger.movements(query(changes))).items
const descriptions = (items: Movement[]) => items.map(({ description }) => description)

beforeAll(async () => {
  db = await createDatabase()
  await db.provision('auth-ana')
  ledger = db.ledger(ANA)
  bank = await openAccount(ledger, 'checking', 'CLP')
  card = await openAccount(ledger, 'credit_card', 'CLP')
  // Varios en el mismo día: el orden necesita un desempate estable.
  for (let i = 1; i <= 6; i++) {
    const spent = clpSingle('expense', card, BigInt(i * 1_000))
    const occurredOn = `2026-01-${i <= 4 ? '10' : '11'}`
    entries.push(unwrap(await post(ledger, { ...spent, occurredOn, description: `Compra ${i}` })).entryId)
  }
  const paid = money('CLP', 5_000n)
  const payment = { ...transfer('debt_payment', [bank, paid], [card, paid]), occurredOn: '2026-01-12' }
  entries.push(unwrap(await post(ledger, { ...payment, description: 'Pago 100%_tarjeta' })).entryId)
  unwrap(
    await ledger.reverse({
      idempotency: manual(),
      entryId: entries[0] as EntryId,
      reversedOn: '2026-01-13',
      reason: 'Compra anulada',
    }),
  )
})
// La prueba de volumen inserta asientos sin pasar por los comandos: no corresponden a ninguna intención.
afterAll(() => db.drop(false))

describe('movimientos', () => {
  it('muestra el efecto en cada cuenta y la contraparte', async () => {
    const items = await search({ search: 'pago' })
    expect(items.map(({ accountId, counterAccountName, amount }) => [accountId, counterAccountName, amount])).toEqual([
      [bank, 'credit_card CLP', money('CLP', -5_000n)],
      [card, 'checking CLP', money('CLP', 5_000n)],
    ])
  })

  it.each([1, 2, 3, 100])('paginar de a %i entrega lo mismo, sin repetir ni omitir', async (limit) => {
    const all = await search({})
    expect(all).toHaveLength(9)
    const paged: Movement[] = []
    let cursor: string | null = null
    do {
      const page: MovementPage = unwrap(await ledger.movements(query({ limit, cursor })))
      expect(page.items.length).toBeLessThanOrEqual(limit)
      paged.push(...page.items)
      cursor = page.nextCursor
    } while (cursor !== null)
    expect(paged).toEqual(all)
  })

  it('un registro nuevo no desordena una paginación en curso', async () => {
    const first = unwrap(await ledger.movements(query({ limit: 4, accountId: card })))
    const next = async () =>
      unwrap(await ledger.movements(query({ limit: 4, accountId: card, cursor: first.nextCursor })))
    const before = await next()
    const late = clpSingle('expense', bank, 1n)
    const { entryId } = unwrap(await post(ledger, { ...late, occurredOn: '2026-01-20', description: 'Reciente' }))
    expect(await next()).toEqual(before)
    unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: '2026-01-20', reason: 'Limpieza' }))
  })

  it('filtra por cuenta, fecha, estado y texto literal', async () => {
    expect(descriptions(await search({ accountId: bank, to: '2026-01-19' }))).toEqual(['Pago 100%_tarjeta'])
    expect(descriptions(await search({ from: '2026-01-11', to: '2026-01-11' }))).toEqual(['Compra 6', 'Compra 5'])
    expect(descriptions(await search({ status: 'reversed', accountId: card }))).toEqual(['Compra 1'])
    expect(await search({ status: 'needs_review' })).toEqual([])
    expect(await search({ search: '100%_' })).toHaveLength(2)
    expect(await search({ search: '%' })).toHaveLength(2)
    expect(await search({ search: 'a_b' })).toEqual([])
  })

  it('rechaza cursores ajenos o inventados', async () => {
    for (const cursor of ['x', '00000000-0000-4000-8000-000000000000']) {
      expect(await ledger.movements(query({ cursor }))).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    }
  })

  it('incluye las categorías vigentes', async () => {
    const { rows } = await asSession(db.api, ANA, () =>
      db.api.query(`insert into public.categories (name) values ('Casa'), ('Comida') returning id`),
    )
    const [home, food] = rows.map(({ id }) => id)
    const entryId = entries[2] as EntryId
    const split = (categoryId: CategoryId, minor: bigint) => ({ categoryId, amount: money('CLP', minor) })
    unwrap(await ledger.classify({ idempotency: manual(), entryId, splits: [split(home, 3_000n)] }))
    expect((await search({ search: 'Compra 3' }))[0]?.category).toBe('Casa')
    unwrap(
      await ledger.classify({
        idempotency: manual(),
        entryId,
        splits: [split(home, 1_000n), split(food, 2_000n)],
      }),
    )
    expect((await search({ search: 'Compra 3' }))[0]?.category).toBe('Comida, Casa')
  })
})

describe('cuentas', () => {
  it('una deuda se muestra positiva y el saldo es la suma de las partidas', async () => {
    const accounts = unwrap(await ledger.accounts())
    expect(accounts.map(({ balance, lastPostedOn, status }) => ({ balance, lastPostedOn, status }))).toEqual([
      { balance: { state: 'known', value: money('CLP', -5_000n) }, lastPostedOn: '2026-01-20', status: 'open' },
      { balance: { state: 'known', value: money('CLP', 15_000n) }, lastPostedOn: '2026-01-16', status: 'open' },
    ])
  })

  // El 23 de enero de 2026 es viernes.
  it('un saldo en otra unidad se valoriza con la publicación aplicable, con su fecha y procedencia', async () => {
    const dollars = await openAccount(ledger, 'credit_card', 'USD')
    const spent = single('expense', dollars, money('USD', 10_000n), [quote('USD', '900')])
    unwrap(await post(ledger, spent))
    const published = {
      ...quote('USD', '910.5'),
      source: 'official',
      provider: 'bcch_fx',
      reference: 'Viernes',
    } as const
    await db.publish({ ...published, date: '2026-01-23' })
    const on = async (today: string) => {
      const { rows } = await asSession(db.api, ANA, () =>
        db.api.query('select private.accounts_on($1) as list', [today]),
      )
      const { balance, baseBalance, baseQuote } = AccountSummarySchema.array().parse(rows[0].list).at(-1) ?? {}
      return { balance, baseBalance, baseQuote }
    }
    const balance = { state: 'known', value: money('USD', 10_000n) }
    const value = money('CLP', 91_050n)
    const fx = { ...published, date: '2026-01-23' }
    expect(await on('2026-01-23')).toEqual({
      balance,
      baseBalance: { state: 'known', value },
      baseQuote: { quote: fx, role: 'current' },
    })
    expect(await on('2026-01-25')).toEqual({
      balance,
      baseBalance: { state: 'estimated', value, reasons: ['reference_quote'] },
      baseQuote: { quote: fx, role: 'reference' },
    })
    const unknown = { balance, baseBalance: { state: 'unknown', reasons: ['fx_missing'] }, baseQuote: null }
    expect(await on('2026-01-26')).toEqual(unknown)
    // Hoy no hay ninguna publicación en esta base.
    expect(unwrap(await ledger.accounts()).at(-1)).toMatchObject(unknown)
  })

  it('una reversión conserva la cotización del original, juzgada con la fecha de ese hecho', async () => {
    const dollars = await openAccount(ledger, 'checking', 'USD')
    const official = { ...quote('USD', '905'), source: 'official', provider: 'bcch_fx', reference: 'Viernes' } as const
    const fx = { ...official, date: '2026-01-30' }
    await db.publish(fx)
    const record = async (occurredOn: string) => {
      const spent = single('expense', dollars, money('USD', 100n), [fx])
      const { entryId } = unwrap(await post(ledger, { ...spent, occurredOn }))
      unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: '2026-02-05', reason: 'Error' }))
    }
    await record('2026-01-30')
    await record('2026-02-01')
    const items = await search({ accountId: dollars })
    expect(items.map(({ kind, occurredOn, quotes }) => [kind, occurredOn, quotes])).toEqual([
      ['reversal', '2026-02-05', [{ quote: fx, role: 'reference' }]],
      ['reversal', '2026-02-05', [{ quote: fx, role: 'current' }]],
      ['expense', '2026-02-01', [{ quote: fx, role: 'reference' }]],
      ['expense', '2026-01-30', [{ quote: fx, role: 'current' }]],
    ])
  })
})

it('entrega las publicaciones oficiales vigentes para la fecha, sin las revocadas', async () => {
  const dollar = { ...quote('USD', '900'), source: 'official', provider: 'bcch_fx', reference: 'Viernes' } as const
  // El 16 de enero de 2026 es viernes.
  await db.publish({ ...dollar, date: '2026-01-16' })
  await db.publish({ ...dollar, date: '2026-01-15', rate: '890.5', reference: 'Jueves' })
  // Solo el dólar observado se usa en fin de semana.
  await db.publish({ ...dollar, date: '2026-01-16', base: 'EUR', rate: '1000' })
  await db.publish({ ...UF, date: '2026-01-16' })
  await db.publish({ ...UF, date: '2026-01-17', rate: '40010' })
  const on = async (quotesOn: string) => {
    const { officialQuotes } = unwrap(
      await ledger.operationBasis({ accountIds: [bank], quotesOn, relatedEntryId: null }),
    )
    return officialQuotes?.map(({ base, rate, date }) => `${base} ${rate} ${date}`)
  }
  expect(await on('2026-01-15')).toEqual(['USD 890.5 2026-01-15'])
  expect(await on('2026-01-16')).toEqual(['CLF 40000 2026-01-16', 'EUR 1000 2026-01-16', 'USD 900 2026-01-16'])
  expect(await on('2026-01-17')).toEqual(['CLF 40010 2026-01-17', 'USD 900 2026-01-16'])
  expect(await on('2026-01-18')).toEqual(['USD 900 2026-01-16'])
  expect(await on('2026-01-19')).toEqual([])
  await db.admin.query(`update public.official_quotes set revoked_at = clock_timestamp() where base = 'USD'`)
  expect(await on('2026-01-17')).toEqual(['CLF 40010 2026-01-17'])
  await expect(db.admin.query('update public.official_quotes set rate = 1')).rejects.toThrow(/revocar/)
  await expect(db.admin.query('delete from public.official_quotes')).rejects.toThrow(/inmutable/)
})

it('la línea de tiempo usa su índice', async () => {
  await db.admin.query(
    `with command as (
       insert into private.commands (id, owner_id, source, reference, name, content_hash, response)
       select gen_random_uuid(), o.id, 'manual', 'carga-' || n, 'post_journal_entry', sha256(''::bytea), '{}'
       from public.owners o, generate_series(1, 3000) n returning id, owner_id
     ), entry as (
       insert into public.journal_entries (
         id, owner_id, command_id, number, kind, intent, occurred_on, posted_on, description, book_unit, posting_count)
       select gen_random_uuid(), owner_id, id, 1000 + row_number() over (), 'expense', '{}', date '2020-01-01' + (random() * 2000)::int, '2026-01-01',
         'Carga sintética', 'CLP', 2 from command returning id, owner_id
     )
     insert into public.postings (entry_id, position, owner_id, account_id, unit, amount, book_amount)
     select e.id, side.position, e.owner_id, a.id, 'CLP', side.amount, side.amount
     from entry e cross join (values (1, -10), (2, 10)) side (position, amount)
     join public.accounts a on a.owner_id = e.owner_id
       and case side.position when 1 then a.product_kind = 'checking' and a.unit = 'CLP' else a.system_role = 'expense' end`,
  )
  await db.admin.query('analyze public.journal_entries, public.postings, public.accounts')
  const { rows } = await asSession(db.api, ANA, () =>
    db.api.query(
      `explain select id from public.journal_entries order by occurred_on desc, recorded_at desc, id desc limit 50`,
    ),
  )
  expect(rows.map((row) => row['QUERY PLAN']).join('\n')).toContain('journal_entries_timeline')
  expect((await search({ limit: 50, search: 'sintética' })).length).toBe(50)
})
