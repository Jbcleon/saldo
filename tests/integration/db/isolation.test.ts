import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type AccountId, type CategoryId, type EntryId, money, type PostEntryRequest } from '@/contracts'
import {
  ANON,
  asSession,
  clpSingle,
  createDatabase,
  manual,
  openAccount,
  post,
  prepare,
  refund,
  SERVICE,
  type Session,
  type TestDatabase,
  transfer,
  unwrap,
  user,
} from './harness'

const ANA = user('auth-ana')
const BETO = user('auth-beto')
const STRANGER = user('auth-sin-vinculo')

let db: TestDatabase
let owners: Record<'ana' | 'beto', string>
let bank: AccountId
let entryId: EntryId
let categoryId: CategoryId

const expense = (accountId: AccountId) => clpSingle('expense', accountId, 1_000n)

const sql = (session: Session, text: string, values: unknown[] = []) =>
  asSession(db.api, session, () => db.api.query(text, values))

beforeAll(async () => {
  db = await createDatabase()
  owners = { ana: await db.provision('auth-ana'), beto: await db.provision('auth-beto') }
  bank = await openAccount(db.ledger(ANA), 'checking', 'CLP')
  await openAccount(db.ledger(BETO), 'checking', 'CLP')
  entryId = unwrap(await post(db.ledger(ANA), expense(bank))).entryId
  const created = await sql(ANA, `insert into public.categories (name) values ('Comida') returning id`)
  categoryId = created.rows[0].id
  unwrap(
    await db.ledger(ANA).classify({
      idempotency: manual(),
      entryId,
      splits: [{ categoryId, amount: { unit: 'CLP', scale: 0, minor: '1000' } }],
    }),
  )
  unwrap(await db.ledger(ANA).enqueue({ operation: expense(bank), reason: 'fx_missing' }))
  await db.admin.query(`insert into public.connections (owner_id, source, label) values ($1, 'file', 'Cartola')`, [
    owners.ana,
  ])
})
afterAll(() => db.drop())

const OWNED = [
  'accounts',
  'audit_events',
  'categories',
  'classification_splits',
  'classifications',
  'connections',
  'journal_entries',
  'postings',
  'reviews',
]

describe('lectura', () => {
  it.each(OWNED)('%s: cada usuario ve solo lo suyo', async (table) => {
    const own = await sql(ANA, `select distinct owner_id from public.${table}`)
    expect(own.rows).toEqual([{ owner_id: owners.ana }])
    const foreign = await sql(BETO, `select 1 from public.${table} where owner_id = $1`, [owners.ana])
    expect(foreign.rows).toEqual([])
    expect((await sql(STRANGER, `select 1 from public.${table}`)).rows).toEqual([])
  })

  it('owners: solo el propio', async () => {
    expect((await sql(BETO, 'select id from public.owners')).rows).toEqual([{ id: owners.beto }])
  })

  // Control: con la misma sesión y la misma consulta, es la política lo que oculta las filas, no la falta de datos.
  it.each(OWNED)('%s: sin RLS otro usuario vería esas filas', async (table) => {
    const foreign = () => sql(BETO, `select owner_id from public.${table} where owner_id = $1 limit 1`, [owners.ana])
    expect((await foreign()).rows).toEqual([])
    await db.admin.query(`alter table public.${table} disable row level security`)
    try {
      expect((await foreign()).rows).toEqual([{ owner_id: owners.ana }])
    } finally {
      await db.admin.query(`alter table public.${table} enable row level security`)
    }
    expect((await foreign()).rows).toEqual([])
  })

  it.each([...OWNED, 'owners', 'units', 'official_quotes'])('%s: anónimo y servicio no pueden leer', async (table) => {
    for (const session of [ANON, SERVICE]) {
      await expect(sql(session, `select 1 from public.${table}`)).rejects.toThrow(/permission denied/)
    }
  })

  it.each(['identity_links', 'commands'])('private.%s: ninguna sesión puede leerla', async (table) => {
    for (const session of [ANA, ANON, SERVICE]) {
      await expect(sql(session, `select 1 from private.${table}`)).rejects.toThrow(/permission denied/)
    }
  })
})

describe('escritura directa', () => {
  it.each([
    ['cambiar un importe', 'update public.postings set amount = 1'],
    ['borrar una partida', 'delete from public.postings'],
    ['cambiar un asiento', `update public.journal_entries set description = 'x'`],
    ['borrar un asiento', 'delete from public.journal_entries'],
    ['borrar una cuenta', 'delete from public.accounts'],
    ['cerrar una cuenta', 'update public.accounts set closed_on = opened_on'],
    ['vaciar el ledger', 'truncate public.postings'],
    ['borrar la auditoría', 'delete from public.audit_events'],
    ['borrar una categoría', 'delete from public.categories'],
    ['borrar una revisión', 'delete from public.reviews'],
    [
      'publicar una tasa oficial',
      `insert into public.official_quotes (provider, base, quote, rate, published_for, reference)
       values ('bcch_fx', 'USD', 'CLP', 1, '2026-01-15', 'x')`,
    ],
    ['cambiar de unidad base', `update public.owners set base_unit = 'USD'`],
    [
      'insertar una partida suelta',
      `insert into public.postings (entry_id, position, owner_id, account_id, unit, amount, book_amount)
       select entry_id, 3, owner_id, account_id, unit, 999, 999 from public.postings limit 1`,
    ],
    [
      'vincularse a otro propietario',
      `insert into private.identity_links (owner_id, subject, reason) select id, 'auth-beto', 'x' from public.owners`,
    ],
    ['asumir el rol de los comandos', 'set role saldo_ledger'],
  ])('%s está prohibido para el dueño y para el servicio', async (_, statement) => {
    for (const session of [ANA, SERVICE, ANON])
      await expect(sql(session, statement)).rejects.toThrow(/permission denied/)
  })

  it('no se puede crear una categoría para otro propietario', async () => {
    await expect(
      sql(BETO, `insert into public.categories (name, owner_id) values ('x', $1)`, [owners.ana]),
    ).rejects.toThrow(/permission denied/)
    await expect(
      sql(BETO, `insert into public.categories (name, parent_id) values ('x', $1)`, [categoryId]),
    ).rejects.toThrow(/foreign key/)
    const { rowCount } = await sql(BETO, `update public.categories set name = 'x' where id = $1`, [categoryId])
    expect(rowCount).toBe(0)
    await expect(sql(STRANGER, `insert into public.categories (name) values ('x')`)).rejects.toThrow()
  })
})

describe('comandos y consultas', () => {
  it('lo ajeno no existe', async () => {
    const beto = db.ledger(BETO)
    const notFound = { ok: false, error: { code: 'not_found' } }
    const clpMoney = { unit: 'CLP', scale: 0, minor: '1000' } as const
    expect(await beto.entry(entryId)).toEqual(notFound)
    const own = await openAccount(beto, 'cash', 'CLP')
    expect(await beto.operationBasis({ accountIds: [bank], quotesOn: '2026-01-15', relatedEntryId: null })).toEqual(
      notFound,
    )
    // La solicitud es válida para Ana. Beto conoce los identificadores y la envía con su propia sesión.
    expect(await beto.post(unwrap(await prepare(db.ledger(ANA), expense(bank))))).toEqual(notFound)
    const moved = money('CLP', 1_000n)
    const missing = '00000000-0000-4000-8000-000000000000' as EntryId
    for (const operation of [
      expense(bank),
      transfer('own_transfer', [own, moved], [bank, moved]),
      refund(own, moved, entryId),
      refund(own, moved, missing),
    ]) {
      expect(await beto.enqueue({ operation, reason: 'fx_missing' })).toEqual(notFound)
    }
    expect(
      await beto.reverse({ idempotency: manual(), entryId, reversedOn: '2026-02-01', reason: 'Intento ajeno' }),
    ).toEqual(notFound)
    expect(await beto.classify({ idempotency: manual(), entryId, splits: [] })).toEqual(notFound)

    const mine = unwrap(await post(beto, expense(own))).entryId
    expect(
      await beto.classify({ idempotency: manual(), entryId: mine, splits: [{ categoryId, amount: clpMoney }] }),
    ).toEqual(notFound)
    expect(unwrap(await beto.accounts()).map(({ id }) => id)).not.toContain(bank)
    const query = { accountId: bank, status: null, from: null, to: null, search: null, cursor: null, limit: 10 }
    expect(unwrap(await beto.movements(query)).items).toEqual([])
  })

  it('una cuenta nominal no se puede usar como si fuera un producto', async () => {
    const { rows } = await sql(ANA, `select id from public.accounts where system_role = 'income'`)
    const request = unwrap(await prepare(db.ledger(ANA), expense(bank)))
    const onNominal: PostEntryRequest = JSON.parse(JSON.stringify(request).replaceAll(bank, rows[0].id))
    expect(await db.ledger(ANA).post(onNominal)).toEqual({ ok: false, error: { code: 'not_found' } })
  })

  it('sin sesión vinculada no hay datos vacíos, hay un error', async () => {
    const request = unwrap(await prepare(db.ledger(ANA), expense(bank)))
    for (const session of [STRANGER, ANON, SERVICE, { role: 'authenticated', subject: null } as const]) {
      const ledger = db.ledger(session)
      expect(await ledger.accounts()).toEqual({ ok: false, error: { code: 'unauthenticated' } })
      expect(await ledger.post(request)).toEqual({ ok: false, error: { code: 'unauthenticated' } })
      const review = { operation: expense(bank), reason: 'fx_missing' }
      expect(await ledger.enqueue(review)).toEqual({ ok: false, error: { code: 'unauthenticated' } })
    }
  })

  it('un propietario dentro de la solicitud se rechaza', async () => {
    const prepared = unwrap(await prepare(db.ledger(ANA), expense(bank)))
    const request = { ...prepared, idempotency: { ...prepared.idempotency, ownerId: owners.beto } }
    const { error } = await db.rpc(ANA).rpc('post_journal_entry', { request })
    expect(error?.message).toBe('invalid_input')
  })

  it('la clave de idempotencia de un usuario no choca con la de otro', async () => {
    const reference = randomUUID()
    const betoBank = await openAccount(db.ledger(BETO), 'savings', 'CLP')
    const first = unwrap(await post(db.ledger(ANA), { ...expense(bank), idempotency: manual(reference) }))
    const second = unwrap(await post(db.ledger(BETO), { ...expense(betoBank), idempotency: manual(reference) }))
    expect([first.outcome, second.outcome]).toEqual(['created', 'created'])
    expect(second.entryId).not.toBe(first.entryId)
  })
})
