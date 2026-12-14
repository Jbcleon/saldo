import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  type AccountId,
  type CategoryId,
  type EntryId,
  type Goal,
  type GoalStatus,
  InstitutionIdSchema,
  money,
  type PostEntryRequest,
  ReceiveImportRequestSchema,
} from '@/contracts'
import {
  ANON,
  asSession,
  clpSingle,
  createCategory,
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
let card: AccountId
let purchase: EntryId
const cardTerms = () => ({
  ...{ idempotency: manual(), accountId: card, effectiveFrom: '2026-01-01' },
  ...{ creditLimit: money('CLP', 1_000_000n), closingDay: 20, dueDay: 5 },
})
const cardStatement = () => ({
  ...{ idempotency: manual(), accountId: card, closingOn: '2026-01-20', dueOn: '2026-02-05' },
  ...{ total: money('CLP', 1_000n), minimum: null },
})
const cardPlan = () => ({
  ...{ idempotency: manual(), entryId: purchase, count: 3, interest: 'none' as const, firstClosingOn: '2026-02-20' },
})

let closingPayment: EntryId
const closingAnswer = () => ({ idempotency: manual(), entryId: closingPayment, answer: 'excluded' as const })

let recurrenceId: string
let goalId: string
let loan: AccountId
const recurrence = (id: string | null, accountId = bank) => ({
  ...{ idempotency: manual(), recurrenceId: id, kind: 'expense' as const, description: 'Arriendo', accountId },
  ...{ categoryId: null, unit: 'CLP' as const, expected: { kind: 'variable' as const, estimate: null } },
  ...{ frequency: { period: 'month' as const, every: 1, day: 15 }, toleranceDays: 0, startsOn: '2026-01-01' },
})
const ending = () => ({ idempotency: manual(), recurrenceId, endsOn: null })
const occurrence = () => ({
  ...{ idempotency: manual(), recurrenceId, expectedOn: '2026-01-15' },
  resolution: { state: 'settled' as const, entryId },
})
const goal = (id: string | null, covers: Goal['covers'] = null) => ({
  ...{ idempotency: manual(), goalId: id, name: 'Viaje', target: null, targetOn: null, covers },
})
const goalStatus = (status: GoalStatus) => ({ idempotency: manual(), goalId, status })
const reserve = (id: string, accountId: AccountId, minor = 1n) => ({
  ...{ idempotency: manual(), goalId: id, accountId, amount: money('CLP', minor) },
})
const loanSchedule = () => ({
  ...{ idempotency: manual(), accountId: loan, asOf: '2026-01-01', source: 'manual' as const },
  installments: [{ number: 1, dueOn: '2026-02-01', total: money('CLP', 1n), breakdown: null }],
})
const settlement = (entryIds: EntryId[]) => ({ idempotency: manual(), accountId: loan, number: 1, entryIds })
const horizon = () => ({ idempotency: manual(), horizon: 3 as const })

let recordId: string
let syncId: string
const SOURCE = { institutionId: InstitutionIdSchema.parse('banco-ejemplo'), ref: '1234', unit: 'CLP' as const }
const MAIL = { channel: 'email' as const, provider: 'correo-ejemplo' }
const received = () =>
  ReceiveImportRequestSchema.parse({
    ...{ connection: MAIL, institutionId: SOURCE.institutionId, sourceId: 'banco-ejemplo.aviso', adapterVersion: 1 },
    ...{ document: { key: 'mensaje-1', name: 'Aviso', issuedOn: null }, notices: [] },
    sections: [
      {
        ...{ account: { ref: SOURCE.ref, unit: 'CLP', products: ['checking'] }, accountId: bank },
        records: [
          {
            key: 'r-1',
            content: {
              type: 'movement',
              movement: {
                ...{ externalId: null, occurredOn: '2026-01-15', postedOn: '2026-01-15', direction: 'out' },
                ...{ amount: money('CLP', 1n), original: null, description: 'Compra', nature: 'purchase' },
                ...{ installment: null, locator: 'mensaje' },
              },
            },
          },
        ],
      },
    ],
  })
const rule = () => ({
  ...{ idempotency: manual(), ruleId: null, contains: 'Compra', direction: null, institutionId: null },
  ...{ accountId: null, categoryId, enabled: true },
})
const finished = () => ({ result: 'failed' as const, syncId, reason: 'unavailable' as const })

const expense = (accountId: AccountId) => clpSingle('expense', accountId, 1_000n)

const sql = (session: Session, text: string, values: unknown[] = []) =>
  asSession(db.api, session, () => db.api.query(text, values))

beforeAll(async () => {
  db = await createDatabase()
  owners = { ana: await db.provision('auth-ana'), beto: await db.provision('auth-beto') }
  bank = await openAccount(db.ledger(ANA), 'checking', 'CLP')
  await openAccount(db.ledger(BETO), 'checking', 'CLP')
  entryId = unwrap(await post(db.ledger(ANA), expense(bank))).entryId
  categoryId = await createCategory(db.ledger(ANA), 'Comida')
  unwrap(
    await db.ledger(ANA).classify({
      idempotency: manual(),
      entryId,
      splits: [{ categoryId, amount: { unit: 'CLP', scale: 0, minor: '1000' } }],
    }),
  )
  unwrap(await db.ledger(ANA).enqueue({ operation: expense(bank), reason: 'fx_missing' }))
  const dismissed = unwrap(await db.ledger(ANA).enqueue({ operation: expense(bank), reason: 'fx_missing' }))
  unwrap(await db.ledger(ANA).resolve({ action: 'dismiss', reviewId: dismissed.reviewId, note: null }))
  card = await openAccount(db.ledger(ANA), 'credit_card', 'CLP')
  purchase = unwrap(await post(db.ledger(ANA), expense(card))).entryId
  unwrap(await db.ledger(ANA).cards.setTerms(cardTerms()))
  unwrap(await db.ledger(ANA).cards.recordStatement(cardStatement()))
  unwrap(await db.ledger(ANA).cards.setInstallmentPlan(cardPlan()))
  const settled = transfer('debt_payment', [bank, money('CLP', 1n)], [card, money('CLP', 1n)])
  closingPayment = unwrap(await post(db.ledger(ANA), { ...settled, postedOn: '2026-01-20' })).entryId
  unwrap(await db.ledger(ANA).cards.answerClosingPayment(closingAnswer()))
  const unopened = await openAccount(db.ledger(ANA), 'cash', 'CLP', false)
  unwrap(await db.ledger(ANA).recordOpening({ idempotency: manual(), accountId: unopened, opening: null }))
  const { planning } = db.ledger(ANA)
  recurrenceId = unwrap(await planning.saveRecurrence(recurrence(null))).recurrenceId
  unwrap(await planning.endRecurrence(ending()))
  unwrap(await planning.resolveOccurrence(occurrence()))
  goalId = unwrap(await planning.saveGoal(goal(null))).goalId
  const saved = await openAccount(db.ledger(ANA), 'savings', 'CLP')
  unwrap(await post(db.ledger(ANA), clpSingle('income', saved, 10n)))
  unwrap(await planning.setGoalStatus(goalStatus('active')))
  unwrap(await planning.setReserve(reserve(goalId, saved, 10n)))
  loan = await openAccount(db.ledger(ANA), 'consumer_loan', 'CLP')
  unwrap(await planning.setLoanSchedule(loanSchedule()))
  const paid = transfer('debt_payment', [bank, money('CLP', 1n)], [loan, money('CLP', 1n)])
  unwrap(await planning.settleLoanInstallment(settlement([unwrap(await post(db.ledger(ANA), paid)).entryId])))
  unwrap(await planning.setHorizon(horizon()))
  const { imports } = db.ledger(ANA)
  unwrap(await imports.receive(received()))
  recordId = unwrap(await imports.basis()).pending[0]?.id ?? ''
  unwrap(await imports.resolve({ action: 'dismiss', recordId, note: null }))
  unwrap(await imports.saveRule(rule()))
  syncId = unwrap(await imports.startSync({ connection: MAIL })).syncId
  unwrap(await imports.finishSync(finished()))
})
afterAll(() => db.drop())

const OWNED = [
  'accounts',
  'audit_events',
  'card_statements',
  'card_terms',
  'categories',
  'category_rules',
  'classification_splits',
  'classifications',
  'closing_payment_answers',
  'connections',
  'goal_reserves',
  'goal_statuses',
  'goal_versions',
  'goals',
  'import_batches',
  'import_decisions',
  'import_records',
  'installment_plans',
  'journal_entries',
  'loan_installments',
  'loan_schedules',
  'loan_settlement_entries',
  'loan_settlements',
  'occurrence_resolutions',
  'opening_declarations',
  'planning_horizons',
  'postings',
  'recurrence_ends',
  'recurrence_versions',
  'recurrences',
  'review_dismissals',
  'reviews',
  'source_links',
  'sync_results',
  'sync_runs',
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
    ['cambiar un registro importado', `update public.import_records set content = '{}'`],
    ['borrar una decisión', 'delete from public.import_decisions'],
    ['crear una conexión', `insert into public.connections (source, label, provider) values ('file', 'x', 'x')`],
    ['crear una categoría', `insert into public.categories (name) values ('x')`],
    ['renombrar una categoría', `update public.categories set name = 'x'`],
    [
      'declarar un saldo inicial',
      `insert into public.opening_declarations (command_id, owner_id, account_id, since)
       select gen_random_uuid(), owner_id, id, 1 from public.accounts`,
    ],
    [
      'descartar una revisión',
      'insert into public.review_dismissals (review_id, owner_id) select id, owner_id from public.reviews',
    ],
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
    const { error } = await db.rpc(BETO).rpc('create_category', {
      request: { name: 'x', parentId: null, ownerId: owners.ana },
    })
    expect(error?.message).toBe('invalid_input')
    const { create, rename, archive } = db.ledger(BETO).categories
    expect(await create({ name: 'x', parentId: categoryId })).toEqual({ ok: false, error: { code: 'invalid_input' } })
    const notFound = { ok: false, error: { code: 'not_found' } }
    expect(await rename({ categoryId, name: 'x' })).toEqual(notFound)
    expect(await archive({ categoryId, archived: true })).toEqual(notFound)
    expect(await db.ledger(STRANGER).categories.create({ name: 'x', parentId: null })).toEqual({
      ok: false,
      error: { code: 'unauthenticated' },
    })
    // Aunque el rol de los comandos intentara escribir por otro, la política lo impide.
    await db.admin.query('begin')
    await db.admin.query(`set local role saldo_ledger`)
    await db.admin.query(`select set_config('request.jwt.claims', '{"sub": "auth-beto"}', true)`)
    await expect(
      db.admin.query(`insert into public.categories (name, owner_id) values ('x', $1)`, [owners.ana]),
    ).rejects.toThrow(/row-level security/)
    await db.admin.query('rollback')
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
    expect(await beto.entryDetail(entryId)).toEqual(notFound)
    expect(await beto.cards.basis({ accountId: card })).toEqual(notFound)
    expect(await beto.cards.setTerms(cardTerms())).toEqual(notFound)
    expect(await beto.cards.recordStatement(cardStatement())).toEqual(notFound)
    expect(await beto.cards.setInstallmentPlan(cardPlan())).toEqual(notFound)
    expect(await beto.cards.answerClosingPayment(closingAnswer())).toEqual(notFound)
    expect(unwrap(await beto.cards.basis({ accountId: null }))).toEqual([])
    expect(await beto.planning.saveRecurrence(recurrence(null))).toEqual(notFound)
    expect(await beto.planning.saveRecurrence(recurrence(recurrenceId, own))).toEqual(notFound)
    expect(await beto.planning.saveRecurrence({ ...recurrence(null, own), categoryId })).toEqual(notFound)
    expect(await beto.planning.endRecurrence(ending())).toEqual(notFound)
    expect(await beto.planning.resolveOccurrence(occurrence())).toEqual(notFound)
    expect(await beto.planning.saveGoal(goal(goalId))).toEqual(notFound)
    expect(await beto.planning.saveGoal(goal(null, { kind: 'recurrence', recurrenceId }))).toEqual(notFound)
    expect(await beto.planning.saveGoal(goal(null, { kind: 'debt', accountId: card }))).toEqual(notFound)
    expect(await beto.planning.setGoalStatus(goalStatus('cancelled'))).toEqual(notFound)
    expect(await beto.planning.setReserve(reserve(goalId, own))).toEqual(notFound)
    expect(await beto.planning.setLoanSchedule(loanSchedule())).toEqual(notFound)
    expect(await beto.planning.settleLoanInstallment(settlement([]))).toEqual(notFound)
    expect(await beto.imports.receive(received())).toEqual(notFound)
    expect(await beto.imports.record(recordId)).toEqual(notFound)
    expect(await beto.imports.resolve({ action: 'reopen', recordId })).toEqual(notFound)
    expect(await beto.imports.linkAccount({ ...SOURCE, accountId: bank })).toEqual(notFound)
    expect(await beto.imports.saveRule(rule())).toEqual(notFound)
    expect(await beto.imports.finishSync(finished())).toEqual(notFound)
    expect(unwrap(await beto.imports.basis())).toMatchObject({
      ...{ connections: [], batches: [], pending: [], entries: [], links: [], rules: [] },
    })
    expect(unwrap(await beto.planning.basis())).toMatchObject({
      ...{ horizon: 1, cards: [], recurrences: [], loans: [], goals: [] },
    })
    // Con algo propio, lo ajeno tampoco se puede usar. El nombre de una meta de Ana no impide usarlo.
    const ownRecurrence = unwrap(await beto.planning.saveRecurrence(recurrence(null, own))).recurrenceId
    expect(await beto.planning.resolveOccurrence({ ...occurrence(), recurrenceId: ownRecurrence })).toEqual(notFound)
    const ownGoal = unwrap(await beto.planning.saveGoal(goal(null))).goalId
    expect(await beto.planning.setReserve(reserve(ownGoal, bank))).toEqual(notFound)
    expect(await beto.account(bank)).toEqual(notFound)
    const idempotency = manual()
    expect(await beto.recordOpening({ idempotency, accountId: bank, opening: null })).toEqual(notFound)
    expect(await beto.closeAccount({ idempotency, accountId: bank, closedOn: '2026-12-01' })).toEqual(notFound)
    const [pending] = unwrap(await db.ledger(ANA).reviews.list({ cursor: null, limit: 1 })).items
    if (pending === undefined) throw new Error('falta la revisión de Ana')
    expect(await beto.reviews.get(pending.id)).toEqual(notFound)
    expect(await beto.resolve({ action: 'dismiss', reviewId: pending.id, note: null })).toEqual(notFound)
    expect(await beto.reviews.list({ cursor: pending.id, limit: 1 })).toEqual({
      ok: false,
      error: { code: 'invalid_input' },
    })
    expect(unwrap(await beto.reviews.list({ cursor: null, limit: 10 })).items).toEqual([])
    expect(unwrap(await beto.categories.list())).toEqual([])
    expect(unwrap(await beto.overviewBasis())).toMatchObject({ accounts: [{}, { accountId: own }], reviewCount: 0 })

    const trend = await db.rpc(BETO).rpc('trend_basis', { request: { months: 24 } })
    const { months } = trend.data as { months: { system: { expense: { minor: string } } }[] }
    expect(new Set(months.map(({ system }) => system.expense.minor))).toEqual(new Set(['0']))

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
      const trend = await db.rpc(session).rpc('trend_basis', { request: { months: 24 } })
      expect(trend.error?.message).toMatch(/^(unauthenticated|permission denied)/)
      const review = { operation: expense(bank), reason: 'fx_missing' }
      for (const call of [
        () => ledger.enqueue(review),
        () => ledger.resolve({ action: 'dismiss', reviewId: entryId, note: null }),
        () => ledger.reviews.list({ cursor: null, limit: 1 }),
        () => ledger.reviews.get(entryId),
        () => ledger.account(bank),
        () => ledger.entryDetail(entryId),
        () => ledger.quoteBasis({ quotesOn: '2026-01-15' }),
        () => ledger.overviewBasis(),
        () => ledger.recordOpening({ idempotency: manual(), accountId: bank, opening: null }),
        () => ledger.closeAccount({ idempotency: manual(), accountId: bank, closedOn: '2026-12-01' }),
        () => ledger.cards.basis({ accountId: null }),
        () => ledger.cards.setTerms(cardTerms()),
        () => ledger.cards.recordStatement(cardStatement()),
        () => ledger.cards.setInstallmentPlan(cardPlan()),
        () => ledger.cards.answerClosingPayment(closingAnswer()),
        () => ledger.planning.basis(),
        () => ledger.planning.saveRecurrence(recurrence(null)),
        () => ledger.planning.endRecurrence(ending()),
        () => ledger.planning.resolveOccurrence(occurrence()),
        () => ledger.planning.saveGoal(goal(null)),
        () => ledger.planning.setGoalStatus(goalStatus('completed')),
        () => ledger.planning.setReserve(reserve(goalId, bank)),
        () => ledger.planning.setLoanSchedule(loanSchedule()),
        () => ledger.planning.settleLoanInstallment(settlement([])),
        () => ledger.planning.setHorizon(horizon()),
        () => ledger.imports.basis(),
        () => ledger.imports.record(recordId),
        () => ledger.imports.receive(received()),
        () => ledger.imports.resolve({ action: 'reopen', recordId }),
        () => ledger.imports.linkAccount({ ...SOURCE, accountId: bank }),
        () => ledger.imports.saveRule(rule()),
        () => ledger.imports.startSync({ connection: MAIL }),
        () => ledger.imports.finishSync(finished()),
        () => ledger.categories.list(),
        () => ledger.categories.create({ name: 'x', parentId: null }),
        () => ledger.categories.rename({ categoryId, name: 'x' }),
        () => ledger.categories.archive({ categoryId, archived: true }),
      ])
        expect(await call()).toEqual({ ok: false, error: { code: 'unauthenticated' } })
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
