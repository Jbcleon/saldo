import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  type AccountId,
  type EntryId,
  type JournalDraft,
  type Money,
  money,
  type ProductKind,
  type RecordOpeningRequest,
  type UnitCode,
} from '@/contracts'
import { buildOpening } from '@/domain/ledger'
import {
  asSession,
  clpSingle,
  createDatabase,
  DAY,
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

let db: TestDatabase
let ledger: ReturnType<TestDatabase['ledger']>
let subject: string
beforeAll(async () => {
  db = await createDatabase()
  await db.publish(UF)
})
beforeEach(async () => {
  subject = randomUUID()
  await db.provision(subject)
  ledger = db.ledger(user(subject))
})
// Al terminar se recalcula toda la historia: cada apertura y cierre aceptado tiene que poder restaurarse.
afterAll(() => db.drop())

const code = (value: string) => ({ ok: false, error: { code: value } })
const RATES: Partial<Record<UnitCode, typeof UF>> = { USD: quote('USD', '950'), CLF: UF }
const usd = (minor: bigint) => money('USD', minor)
const clp = (minor: bigint) => money('CLP', minor)

/** Cuenta sin apertura conocida, abierta el día que tiene cotizaciones. */
async function unopened(productKind: ProductKind, unit: UnitCode): Promise<AccountId> {
  const account = { name: `${productKind} ${unit}`, institution: null, productKind, unit, openedOn: DAY }
  const opened = await ledger.openAccount({ idempotency: manual(), account, opening: null, openingKnown: false })
  return unwrap(opened).accountId
}

/** El asiento lo construye el motor: la apertura posterior es la misma, con la partida en la cuenta ya creada. */
function openingOf(accountId: AccountId, productKind: ProductKind, balance: Money): RecordOpeningRequest {
  const rate = RATES[balance.unit]
  const built = unwrap(
    buildOpening(
      {
        idempotency: manual(),
        name: 'x',
        institution: null,
        productKind,
        unit: balance.unit,
        openedOn: DAY,
        openingBalance: balance,
        fxQuotes: rate === undefined ? [] : [rate],
      },
      'CLP',
      [UF],
    ),
  )
  const postings = built.opening?.postings.map((posting) =>
    posting.account.kind === 'opening' ? { ...posting, account: { kind: 'account' as const, id: accountId } } : posting,
  )
  return {
    idempotency: built.idempotency,
    accountId,
    opening: postings ? ({ ...built.opening, postings } as JournalDraft) : null,
  }
}
const detail = async (id: AccountId) => unwrap(await ledger.account(id))
const count = async (table: string) =>
  (await asSession(db.api, user(subject), () => db.api.query(`select count(*)::int as n from public.${table}`))).rows[0]
    .n

describe('apertura posterior', () => {
  it.each<[ProductKind, Money, bigint]>([
    ['checking', clp(150_000n), 150_000n],
    ['credit_card', clp(80_000n), -80_000n],
    ['savings', usd(10_050n), 95_475n],
    ['mortgage', money('CLF', 12_345_678n), -49_382_712n],
  ])('%s %o: escribe un asiento y la cuenta pasa a conocida', async (kind, balance, cost) => {
    const id = await unopened(kind, balance.unit)
    expect((await detail(id)).openingKnown).toBe(false)
    const request = openingOf(id, kind, balance)
    const created = unwrap(await ledger.recordOpening(request))
    expect(created).toMatchObject({ outcome: 'created', accountId: id })
    expect(await detail(id)).toMatchObject({
      openingKnown: true,
      account: { balance: { state: 'known', value: balance }, lastPostedOn: DAY },
    })
    const basis = unwrap(await ledger.operationBasis({ accountIds: [id], quotesOn: DAY, relatedEntryId: null }))
    expect(basis.accounts[0]).toMatchObject({ version: 1, openingKnown: true, cost: clp(cost) })
    expect(unwrap(await ledger.entry(created.openingEntryId as EntryId))).toMatchObject(request.opening ?? {})

    expect(unwrap(await ledger.recordOpening(request))).toEqual({ ...created, outcome: 'replayed' })
    expect(await ledger.recordOpening({ ...request, opening: null })).toEqual(code('idempotency_conflict'))
    expect(await ledger.recordOpening({ ...request, idempotency: manual() })).toEqual(code('already_opened'))
    expect(await count('journal_entries')).toBe(1)
  })

  it('cero es una respuesta: no genera asiento, pero queda registrada y la cuenta pasa a conocida', async () => {
    const id = await unopened('checking', 'CLP')
    unwrap(await post(ledger, clpSingle('income', id, 500n)))
    const request = { idempotency: manual(), accountId: id, opening: null }
    expect(unwrap(await ledger.recordOpening(request))).toEqual({
      outcome: 'created',
      accountId: id,
      openingEntryId: null,
    })
    expect(unwrap(await ledger.recordOpening(request)).outcome).toBe('replayed')
    expect(await detail(id)).toMatchObject({ openingKnown: true, account: { balance: { value: clp(500n) } } })
    expect([await count('journal_entries'), await count('opening_declarations')]).toEqual([1, 1])
    expect(await ledger.recordOpening({ ...request, idempotency: manual() })).toEqual(code('already_opened'))
  })

  it('en pesos suma a lo ya registrado y rechaza un saldo fuera de rango', async () => {
    const id = await unopened('checking', 'CLP')
    unwrap(await post(ledger, clpSingle('expense', id, 300n)))
    unwrap(await ledger.recordOpening(openingOf(id, 'checking', clp(1_000n))))
    expect((await detail(id)).account.balance).toEqual({ state: 'known', value: clp(700n) })

    const full = await unopened('checking', 'CLP')
    const limit = 2n ** 63n - 1n
    unwrap(await post(ledger, clpSingle('income', full, limit)))
    expect(await ledger.recordOpening(openingOf(full, 'checking', clp(1n)))).toEqual(code('out_of_range'))
    expect((await detail(full)).openingKnown).toBe(false)
  })

  it('en otra unidad con movimientos va a revisión: el costo de lo que ya salió no se reconstruye', async () => {
    const id = await unopened('savings', 'USD')
    const move = (type: 'income' | 'expense', rate: string) =>
      post(ledger, single(type, id, usd(1_000n), [quote('USD', rate)]))
    unwrap(await move('income', '950'))
    for (const opening of [openingOf(id, 'savings', usd(100n)), openingOf(id, 'savings', usd(0n))])
      expect(await ledger.recordOpening(opening)).toEqual(code('review_required'))
    // Cantidad cero con costo pendiente tampoco alcanza; cuando ambos vuelven a cero, sí.
    const { entryId } = unwrap(await move('expense', '900'))
    expect(await ledger.recordOpening(openingOf(id, 'savings', usd(100n)))).toEqual(code('review_required'))
    unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: DAY, reason: 'Tasa errada' }))
    unwrap(await move('expense', '950'))
    unwrap(await ledger.recordOpening(openingOf(id, 'savings', usd(100n))))
    expect((await detail(id)).account.balance).toEqual({ state: 'known', value: usd(100n) })
  })

  it('una apertura revertida se puede registrar de nuevo, también como cero', async () => {
    const id = await unopened('savings', 'USD')
    const open = async (balance: Money) => unwrap(await ledger.recordOpening(openingOf(id, 'savings', balance)))
    for (const amount of [700n, 800n]) {
      const entryId = (await open(usd(amount))).openingEntryId as EntryId
      unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: DAY, reason: 'Mal digitado' }))
      expect((await detail(id)).openingKnown).toBe(false)
    }
    await open(usd(0n))
    expect(await detail(id)).toMatchObject({ openingKnown: true, account: { balance: { value: usd(0n) } } })
  })

  it('lo anterior a la declaración conserva su cobertura desconocida y lo posterior mide la diferencia', async () => {
    const bank = await openAccount(ledger, 'checking', 'CLP')
    const id = await unopened('savings', 'USD')
    const buy = (rate: string, paid: bigint) =>
      post(ledger, transfer('own_transfer', [bank, clp(paid)], [id, usd(1_000n)], [quote('USD', rate)]))
    const sell = (rate: string, got: bigint) =>
      post(ledger, transfer('own_transfer', [id, usd(1_000n)], [bank, clp(got)], [quote('USD', rate)]))
    const entry = async (result: Awaited<ReturnType<typeof post>>) => unwrap(await ledger.entry(unwrap(result).entryId))
    expect((await entry(await buy('900', 9_000n))).unmeasuredFx).toEqual([id])
    expect((await entry(await sell('900', 9_000n))).unmeasuredFx).toEqual([id])
    unwrap(await ledger.recordOpening({ idempotency: manual(), accountId: id, opening: null }))
    expect((await entry(await buy('900', 9_000n))).unmeasuredFx).toEqual([])
    expect((await entry(await sell('950', 9_500n))).postings.at(-1)).toMatchObject({
      account: { role: 'fx_gain' },
      bookAmount: clp(-500n),
    })
  })

  it('solo acepta el asiento que corresponde a la cuenta y a su fecha', async () => {
    const id = await unopened('savings', 'USD')
    const request = openingOf(id, 'savings', usd(700n))
    const opening = request.opening as JournalDraft
    const [balance, equity] = opening.postings
    if (balance === undefined || equity === undefined) throw new Error('faltan partidas')
    const other = await unopened('savings', 'USD')
    const wrong = [
      { ...opening, occurredOn: '2026-01-16' },
      { ...opening, description: 'Otra cosa' },
      { ...opening, postings: [{ ...balance, account: { kind: 'opening' } }, equity] },
      { ...opening, postings: [{ ...balance, account: { kind: 'account', id: other } }, equity] },
      { ...opening, postings: [balance, { ...equity, account: { kind: 'system', role: 'income' } }] },
      { ...opening, postings: [{ ...balance, bookAmount: clp(1n) }, equity] },
      { ...opening, postings: [{ ...balance, amount: usd(0n) }, equity] },
      {},
      [],
      'x',
    ]
    for (const draft of wrong) {
      const { error } = await db.rpc(user(subject)).rpc('record_opening', { request: { ...request, opening: draft } })
      expect(error?.message).toBe('invalid_input')
    }
    expect(await count('journal_entries')).toBe(0)
    const missing = randomUUID() as AccountId
    expect(await ledger.recordOpening({ ...request, accountId: missing })).toEqual(code('not_found'))
  })
})

describe('cierre', () => {
  const close = (accountId: AccountId, closedOn = '2026-03-01', idempotency = manual()) =>
    ledger.closeAccount({ idempotency, accountId, closedOn })

  it('cierra una cuenta en cero sin escribir asientos y solo una vez', async () => {
    const id = await openAccount(ledger, 'checking', 'CLP')
    const key = manual()
    expect(unwrap(await close(id, '2026-03-01', key))).toEqual({ outcome: 'created', accountId: id })
    expect(unwrap(await close(id, '2026-03-01', key)).outcome).toBe('replayed')
    expect(await close(id, '2026-03-02', key)).toEqual(code('idempotency_conflict'))
    expect(await close(id)).toEqual(code('account_closed'))
    expect(await detail(id)).toMatchObject({ closedOn: '2026-03-01', account: { status: 'closed' } })
    expect(await count('journal_entries')).toBe(0)
  })

  it('exige saldo conocido y cero, en cantidad y en costo', async () => {
    expect(await close(await openAccount(ledger, 'checking', 'CLP', false))).toEqual(code('balance_unknown'))
    const bank = await openAccount(ledger, 'checking', 'CLP')
    const { entryId } = unwrap(await post(ledger, clpSingle('income', bank, 1n)))
    expect(await close(bank)).toEqual(code('balance_not_zero'))
    unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: '2026-02-10', reason: 'Error' }))
    unwrap(await close(bank))

    // Dólares traspasados sin costo: la cantidad vuelve a cero junto con el costo.
    const dollars = await openAccount(ledger, 'savings', 'USD')
    const move = (type: 'income' | 'expense', rate: string) =>
      post(ledger, single(type, dollars, usd(1_000n), [quote('USD', rate)]))
    unwrap(await move('income', '950'))
    expect(await close(dollars)).toEqual(code('balance_not_zero'))
    unwrap(await move('expense', '900'))
    unwrap(await close(dollars))
  })

  it('una cantidad cero con costo pendiente no se puede cerrar', async () => {
    const id = await unopened('savings', 'USD')
    const { entryId } = unwrap(await post(ledger, single('income', id, usd(1_000n), [quote('USD', '950')])))
    const spent = unwrap(await post(ledger, single('expense', id, usd(1_000n), [quote('USD', '900')]))).entryId
    expect(await close(id)).toEqual(code('balance_unknown'))
    for (const target of [spent, entryId])
      unwrap(await ledger.reverse({ idempotency: manual(), entryId: target, reversedOn: DAY, reason: 'Error' }))
    unwrap(await ledger.recordOpening({ idempotency: manual(), accountId: id, opening: null }))
    unwrap(await close(id))
  })

  it('la fecha no puede ser anterior a la apertura ni al último movimiento', async () => {
    const id = await openAccount(ledger, 'checking', 'CLP')
    expect(await close(id, '2025-12-31')).toEqual(code('invalid_input'))
    unwrap(await post(ledger, clpSingle('income', id, 10n)))
    unwrap(await post(ledger, clpSingle('expense', id, 10n)))
    // El hecho fue el 15 y se contabilizó el 16.
    expect(await close(id, '2026-01-15')).toEqual(code('invalid_input'))
    unwrap(await close(id, '2026-01-16'))
  })

  it('la fecha no puede ser posterior a hoy en Santiago', async () => {
    const id = await openAccount(ledger, 'checking', 'CLP')
    const { rows } = await db.admin.query(`
      select today::text, (today + 1)::text as tomorrow
      from (select (now() at time zone 'America/Santiago')::date as today) now`)
    expect(await close(id, rows[0].tomorrow)).toEqual(code('invalid_input'))
    expect(await detail(id)).toMatchObject({ closedOn: null, account: { status: 'open' } })
    unwrap(await close(id, rows[0].today))
  })

  it('cerrada, no admite apertura, movimientos ni reversiones', async () => {
    const id = await openAccount(ledger, 'checking', 'CLP')
    const { entryId } = unwrap(await post(ledger, clpSingle('income', id, 10n)))
    unwrap(await post(ledger, clpSingle('expense', id, 10n)))
    unwrap(await close(id))
    const closed = code('account_closed')
    expect(await ledger.recordOpening({ idempotency: manual(), accountId: id, opening: null })).toEqual(closed)
    expect(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: '2026-03-02', reason: 'x' })).toEqual(
      closed,
    )
    const bank = await openAccount(ledger, 'checking', 'CLP')
    expect(await post(ledger, transfer('own_transfer', [bank, clp(1n)], [id, clp(1n)]))).toMatchObject({ ok: false })
    expect(unwrap(await ledger.accounts()).find((account) => account.id === id)?.status).toBe('closed')
  })
})

const pesos = (minor: bigint) => money('CLP', minor)
it('actualizar una base con datos agrega la cuenta de seguros y conserva la historia', async () => {
  const old = await createDatabase('20261213220000_loan_payments.sql')
  await old.provision('ana')
  const ana = old.ledger(user('ana'))
  const checking = await openAccount(ana, 'checking', 'CLP')
  const loan = await openAccount(ana, 'consumer_loan', 'CLP')
  const plain = transfer('debt_payment', [checking, pesos(100n)], [loan, pesos(100n)])
  const { entryId } = unwrap(await post(ana, plain))
  const before = unwrap(await ana.entry(entryId))

  await old.upgrade()
  expect(unwrap(await ana.entry(entryId))).toEqual(before)
  // Repetir un pago anterior sigue siendo el mismo, y los nuevos ya admiten cargos.
  expect(unwrap(await post(ana, plain))).toMatchObject({ outcome: 'replayed', entryId })
  const charges = { interest: pesos(20n), fees: null, insurance: pesos(5n) }
  const charged = { ...transfer('debt_payment', [checking, pesos(100n)], [loan, pesos(75n)]), charges }
  const { postings } = unwrap(await ana.entry(unwrap(await post(ana, charged)).entryId))
  expect(postings.map(({ account, amount }) => [account.kind === 'system' ? account.role : '', amount.minor])).toEqual([
    ['', '-100'],
    ['', '75'],
    ['interest', '20'],
    ['insurance', '5'],
  ])
  expect(unwrap(await ana.account(loan)).account.balance).toEqual({ state: 'known', value: pesos(-175n) })
  await old.drop()
})

describe('saldo de corte', () => {
  it('concilia la cuenta y conserva sus movimientos', async () => {
    const accountId = await openAccount(ledger, 'checking', 'CLP')
    unwrap(await post(ledger, clpSingle('income', accountId, 20_000n)))
    unwrap(await post(ledger, clpSingle('expense', accountId, 3_000n)))
    const through = '2026-01-16'
    const request = {
      accountId,
      idempotency: manual(),
      through,
      balance: { ...clp(12_000n), unit: 'CLP' as const },
    }

    const cut = unwrap(await ledger.recordBalanceCut(request))
    expect(cut).toMatchObject({ accountId, through, outcome: 'created' })
    expect(cut.entryId).not.toBeNull()
    expect(unwrap(await ledger.recordBalanceCut(request))).toMatchObject({ entryId: cut.entryId, outcome: 'replayed' })
    expect(await detail(accountId)).toMatchObject({ account: { balance: { state: 'known', value: request.balance } } })
    expect(unwrap(await ledger.balanceCuts())).toEqual([{ accountId, through }])
    expect(await count('journal_entries')).toBe(3)
  })
})

describe('eliminación de cuentas sin uso', () => {
  it('elimina una cuenta vacía ya cerrada y conserva el resultado al reintentar', async () => {
    const id = unwrap(
      await ledger.openAccount({
        idempotency: manual(),
        account: { name: 'Duplicada', institution: null, productKind: 'checking', unit: 'CLP', openedOn: DAY },
        opening: null,
        openingKnown: true,
      }),
    ).accountId
    unwrap(await ledger.closeAccount({ accountId: id, closedOn: DAY, idempotency: manual() }))
    const request = { accountId: id, idempotency: manual() }
    const other = randomUUID()
    await db.provision(other)
    expect(await db.ledger(user(other)).deleteUnusedAccount(request)).toEqual(code('not_found'))
    expect(unwrap(await ledger.deleteUnusedAccount(request))).toEqual({ outcome: 'created', accountId: id })
    expect(unwrap(await ledger.deleteUnusedAccount(request))).toEqual({ outcome: 'replayed', accountId: id })
    expect(await ledger.account(id)).toEqual(code('not_found'))
  })

  it('protege una cuenta desde su primer asiento', async () => {
    const id = await unopened('checking', 'CLP')
    unwrap(await ledger.recordOpening(openingOf(id, 'checking', clp(1000n))))
    expect(await ledger.deleteUnusedAccount({ accountId: id, idempotency: manual() })).toEqual(code('account_in_use'))
    expect((await detail(id)).account.lastPostedOn).toBe(DAY)
  })
})

describe('eliminación de una cuenta con asientos manuales aislados', () => {
  it('borra apertura y ajuste, reserva la numeración y conserva la otra cuenta', async () => {
    const target = await unopened('checking', 'CLP')
    const keep = await openAccount(ledger, 'checking', 'CLP')
    const opening = openingOf(target, 'checking', clp(64_509n))
    const { openingEntryId } = unwrap(await ledger.recordOpening(opening))
    const stable = unwrap(await post(ledger, clpSingle('income', keep, 500n)))
    const cut = unwrap(
      await ledger.recordBalanceCut({
        accountId: target,
        idempotency: manual(),
        through: '2026-01-16',
        balance: { ...clp(0n), unit: 'CLP' },
      }),
    )
    const before = await detail(keep)
    const keptEntry = await ledger.entry(stable.entryId)
    unwrap(await ledger.closeAccount({ accountId: target, closedOn: '2026-01-16', idempotency: manual() }))
    const request = { accountId: target, idempotency: manual() }
    const other = randomUUID()
    await db.provision(other)
    expect(await db.ledger(user(other)).deleteIsolatedAccount(request)).toEqual(code('not_found'))
    expect(unwrap(await ledger.deleteIsolatedAccount(request))).toMatchObject({ outcome: 'created' })
    expect(unwrap(await ledger.deleteIsolatedAccount(request))).toMatchObject({ outcome: 'replayed' })
    expect(await ledger.recordOpening(opening)).toEqual(code('not_found'))
    expect(await ledger.account(target)).toEqual(code('not_found'))
    expect(await ledger.entry(openingEntryId as EntryId)).toEqual(code('not_found'))
    expect(await ledger.entry(cut.entryId as EntryId)).toEqual(code('not_found'))
    expect(await ledger.entry(stable.entryId)).toEqual(keptEntry)
    expect(await detail(keep)).toEqual(before)
    expect(await count('journal_entries')).toBe(1)
    expect(unwrap(await ledger.balanceCuts())).toEqual([])
    unwrap(
      await ledger.recordBalanceCut({
        accountId: keep,
        idempotency: manual(),
        through: '2026-01-16',
        balance: { ...clp(500n), unit: 'CLP' },
      }),
    )
    expect(unwrap(await ledger.balanceCuts())).toEqual([{ accountId: keep, through: '2026-01-16' }])
    unwrap(await post(ledger, clpSingle('income', keep, 100n)))
    expect(await count('journal_entries')).toBe(2)
  })

  it('borra una declaración inicial en cero y los gastos clasificados propios', async () => {
    const target = await unopened('checking', 'CLP')
    const opening = openingOf(target, 'checking', clp(0n))
    unwrap(await ledger.recordOpening(opening))
    unwrap(await post(ledger, clpSingle('income', target, 500n)))
    const { entryId } = unwrap(await post(ledger, clpSingle('expense', target, 100n)))
    const category = unwrap(await ledger.categories.create({ name: 'Sintética', parentId: null }))
    unwrap(
      await ledger.classify({
        idempotency: manual(),
        entryId,
        splits: [{ categoryId: category.id, amount: clp(100n) }],
      }),
    )
    const balance = unwrap(
      await ledger.recordBalanceCut({
        accountId: target,
        idempotency: manual(),
        through: '2026-01-16',
        balance: { ...clp(400n), unit: 'CLP' },
      }),
    )
    expect(balance.entryId).toBeNull()
    await expect(db.admin.query('delete from public.postings where entry_id = $1', [entryId])).rejects.toBeDefined()
    unwrap(await ledger.deleteIsolatedAccount({ accountId: target, idempotency: manual() }))
    expect(await ledger.recordOpening(opening)).toEqual(code('not_found'))
    expect(await count('journal_entries')).toBe(0)
    expect(await count('opening_declarations')).toBe(0)
    expect(await count('classification_splits')).toBe(0)
    expect(await count('categories')).toBe(1)
  })

  it('rechaza una transferencia sin borrar nada', async () => {
    const target = await openAccount(ledger, 'checking', 'CLP')
    const keep = await openAccount(ledger, 'checking', 'CLP')
    unwrap(await post(ledger, clpSingle('income', target, 1000n)))
    const { entryId } = unwrap(await post(ledger, transfer('own_transfer', [target, clp(300n)], [keep, clp(300n)])))
    expect(await ledger.deleteIsolatedAccount({ accountId: target, idempotency: manual() })).toEqual(
      code('account_in_use'),
    )
    expect(await count('journal_entries')).toBe(2)
    expect(unwrap(await ledger.entry(entryId)).kind).toBe('own_transfer')
    expect((await detail(keep)).account.balance).toEqual({ state: 'known', value: clp(300n) })
  })
})
