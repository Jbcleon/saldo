import { randomUUID } from 'node:crypto'
import fc from 'fast-check'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { availabilityFrom } from '@/application/availability'
import {
  type AccountId,
  type EntryId,
  type Frequency,
  type Goal,
  type GoalStatus,
  type LoanInstallment,
  money,
  type RecordOperation,
  type Recurrence,
  type RecurrenceTerms,
} from '@/contracts'
import { occurrencesOf } from '@/domain/planning'
import {
  clpSingle,
  createCategory,
  createDatabase,
  manual,
  openAccount,
  post,
  type TestDatabase,
  transfer,
  unwrap,
  user,
} from './harness'

let db: TestDatabase
let ledger: ReturnType<TestDatabase['ledger']>
let subject: string
let owner: string
let today: string
let bank: AccountId
let card: AccountId
beforeAll(async () => {
  db = await createDatabase()
  const { rows } = await db.admin.query(`select (now() at time zone 'America/Santiago')::date::text as today`)
  today = rows[0].today
})
beforeEach(async () => {
  subject = randomUUID()
  owner = await db.provision(subject)
  ledger = db.ledger(user(subject))
  bank = await openAccount(ledger, 'checking', 'CLP')
  card = await openAccount(ledger, 'credit_card', 'CLP')
})
// Al terminar se comprueba que todo lo aceptado se pueda restaurar.
afterAll(() => db.drop())

const code = (value: string) => ({ ok: false, error: { code: value } })
const clp = (minor: bigint) => money('CLP', minor)
const raw = async (name: string, request: object) => (await db.rpc(user(subject)).rpc(name, { request })).error?.message
const rawText = async (name: string, request: object, change: (text: string) => string) => {
  const text = JSON.stringify(request)
  const changed = change(text)
  expect(changed).not.toBe(text)
  await db.api.query('begin')
  try {
    await db.api.query('set local role authenticated')
    await db.api.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: subject })])
    await db.api.query(`select public.${name}($1::jsonb)`, [changed])
    return undefined
  } catch (error) {
    return (error as Error).message
  } finally {
    await db.api.query('rollback')
  }
}
const planning = async () => unwrap(await ledger.planning.basis())
const addDays = (date: string, days: number) => {
  const result = new Date(`${date}T00:00:00Z`)
  result.setUTCDate(result.getUTCDate() + days)
  return result.toISOString().slice(0, 10)
}
const written = async () => {
  const { rows } = await db.admin.query(
    `select (select count(*) from public.journal_entries where owner_id = $1)::int as entries,
       (select count(*) from public.postings where owner_id = $1)::int as postings`,
    [owner],
  )
  return rows[0]
}

const terms = (changes: Partial<RecurrenceTerms> = {}): RecurrenceTerms => ({
  ...{ kind: 'expense', description: 'Arriendo', accountId: bank, categoryId: null, unit: 'CLP' },
  ...{ expected: { kind: 'fixed', amount: clp(400_000n) }, frequency: { period: 'month', every: 1, day: 5 } },
  ...{ toleranceDays: 3, startsOn: '2026-01-01' },
  ...changes,
})
const recur = (changes: Partial<RecurrenceTerms> = {}, recurrenceId: string | null = null) =>
  ledger.planning.saveRecurrence({ idempotency: manual(), recurrenceId, ...terms(changes) })
const created = async (changes: Partial<RecurrenceTerms> = {}) => unwrap(await recur(changes)).recurrenceId
const end = (recurrenceId: string, endsOn: string | null) =>
  ledger.planning.endRecurrence({ idempotency: manual(), recurrenceId, endsOn })
type Resolution = Parameters<typeof ledger.planning.resolveOccurrence>[0]['resolution']
const resolve = (recurrenceId: string, expectedOn: string, resolution: Resolution) =>
  ledger.planning.resolveOccurrence({ idempotency: manual(), recurrenceId, expectedOn, resolution })
const settle = (recurrenceId: string, expectedOn: string, entryId: EntryId) =>
  resolve(recurrenceId, expectedOn, { state: 'settled', entryId })
const only = async () => {
  const { recurrences } = await planning()
  expect(recurrences).toHaveLength(1)
  return recurrences[0] as Recurrence
}
const record = async (operation: RecordOperation) => unwrap(await post(ledger, operation)).entryId
const spend = (minor = 400_000n) => record(clpSingle('expense', bank, minor))
const reverse = async (entryId: EntryId) =>
  unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: '2026-02-01', reason: 'Error' }))

describe('recurrencias', () => {
  it('crea, cambia desde una fecha y conserva las condiciones anteriores', async () => {
    const request = { idempotency: manual(), recurrenceId: null, ...terms() }
    const { recurrenceId } = unwrap(await ledger.planning.saveRecurrence(request))
    expect(unwrap(await ledger.planning.saveRecurrence(request))).toEqual({ outcome: 'replayed', recurrenceId })
    expect(await ledger.planning.saveRecurrence({ ...request, toleranceDays: 4 })).toEqual(code('idempotency_conflict'))
    expect(await only()).toEqual({ id: recurrenceId, versions: [terms()], endsOn: null, resolved: [] })

    const home = await createCategory(ledger, 'Casa')
    const weekly = terms({ startsOn: '2026-06-03', frequency: { period: 'week', every: 2 }, categoryId: home })
    const variable = terms({ startsOn: '2026-03-01', expected: { kind: 'variable', estimate: null } })
    const estimated = terms({ startsOn: '2026-03-01', expected: { kind: 'variable', estimate: clp(9n) } })
    for (const version of [weekly, variable, estimated]) unwrap(await recur(version, recurrenceId))
    // Entre dos versiones de la misma fecha rige la última.
    expect((await only()).versions).toEqual([terms(), estimated, weekly])
    expect(await written()).toEqual({ entries: 0, postings: 0 })
  })

  it('rechaza lo que no existe, lo que no corresponde y lo que cambia su naturaleza', async () => {
    const missing = randomUUID()
    expect(await recur({ accountId: missing as AccountId })).toEqual(code('not_found'))
    expect(await recur({ categoryId: missing as never })).toEqual(code('not_found'))
    expect(await recur({}, missing)).toEqual(code('not_found'))
    expect(await recur({ kind: 'income', accountId: card })).toEqual(code('invalid_input'))
    const old = await createCategory(ledger, 'Antigua')
    unwrap(await ledger.categories.archive({ categoryId: old, archived: true }))
    expect(await recur({ categoryId: old })).toEqual(code('invalid_input'))
    const id = await created()
    expect(await recur({ kind: 'income' }, id)).toEqual(code('invalid_input'))
    const inDollars = { unit: 'USD', expected: { kind: 'fixed', amount: money('USD', 1n) } } as const
    expect(await recur(inDollars, id)).toEqual(code('invalid_input'))
    unwrap(await end(id, '2026-05-31'))
    expect(await recur({ startsOn: '2026-06-01' }, id)).toEqual(code('invalid_input'))
    unwrap(await recur({ startsOn: '2026-05-31' }, id))
    const closed = await openAccount(ledger, 'cash', 'CLP')
    unwrap(await ledger.closeAccount({ idempotency: manual(), accountId: closed, closedOn: '2026-03-01' }))
    expect(await recur({ accountId: closed })).toEqual(code('account_closed'))
    expect(await end(missing, null)).toEqual(code('not_found'))
  })

  it('una solicitud directa no guarda datos incompletos ni con otra escritura', async () => {
    const request = { idempotency: manual(), recurrenceId: null, ...terms() }
    for (const wrong of [
      { kind: 'other' },
      { description: ' x' },
      { unit: 'USD' },
      { expected: { kind: 'fixed', amount: null } },
      { expected: { kind: 'fixed', amount: clp(0n) } },
      { expected: { kind: 'fixed', amount: clp(1n), estimate: null } },
      { expected: { kind: 'other', estimate: null } },
      { expected: { kind: 'variable' } },
      { frequency: { period: 'month', every: 1 } },
      { frequency: { period: 'week', every: 1, day: 1 } },
      { frequency: { period: 'week', every: 53 } },
      { frequency: { period: 'month', every: 0, day: 1 } },
      { frequency: { period: 'month', every: '1', day: 1 } },
      { frequency: null },
      { toleranceDays: 16 },
      { toleranceDays: null },
      { startsOn: '2026-02-30' },
      { other: 1 },
    ])
      expect(await raw('save_recurrence', { ...request, ...wrong }), JSON.stringify(wrong)).toBe('invalid_input')
    for (const [from, to] of [
      ['"scale":0', '"scale":0.0'],
      ['"every":1', '"every":1.0'],
      ['"toleranceDays":3', '"toleranceDays":3.0'],
    ] as const)
      expect(await rawText('save_recurrence', request, (text) => text.replace(from, to))).toBe('invalid_input')
    expect((await planning()).recurrences).toEqual([])
  })

  it('terminar solo quita lo que viene y se puede deshacer', async () => {
    const id = await created()
    unwrap(await end(id, '2026-02-28'))
    // Quedan enero y febrero por resolver.
    expect((await only()).endsOn).toBe('2026-02-28')
    unwrap(await resolve(id, '2026-01-05', { state: 'skipped', note: 'Mes gratis' }))
    unwrap(await resolve(id, '2026-02-05', { state: 'skipped', note: null }))
    expect((await planning()).recurrences).toEqual([])
    expect(await resolve(id, '2026-03-05', { state: 'skipped', note: null })).toEqual(code('invalid_input'))
    unwrap(await end(id, null))
    expect(await only()).toMatchObject({
      endsOn: null,
      resolved: [
        { expectedOn: '2026-01-05', resolution: { state: 'skipped', note: 'Mes gratis' } },
        { expectedOn: '2026-02-05', resolution: { state: 'skipped', note: null } },
      ],
    })
    unwrap(await end(id, today))
    expect((await only()).endsOn).toBe(today)
  })
})

describe('ocurrencias', () => {
  it('vincula un movimiento registrado, una sola vez, y conserva el historial', async () => {
    const id = await created()
    const entryId = await spend()
    const before = await written()
    unwrap(await settle(id, '2026-01-05', entryId))
    const resolved = async () => (await only()).resolved
    expect(await resolved()).toEqual([{ expectedOn: '2026-01-05', resolution: { state: 'settled', entryId } }])
    unwrap(await settle(id, '2026-01-05', entryId))
    expect(await settle(id, '2026-02-05', entryId)).toEqual(code('invalid_input'))
    expect(await settle(await created(), '2026-01-05', entryId)).toEqual(code('invalid_input'))
    unwrap(await resolve(id, '2026-01-05', { state: 'pending' }))
    expect((await planning()).recurrences[0]?.resolved).toEqual([])
    unwrap(await settle(id, '2026-02-05', entryId))
    expect(await written()).toEqual(before)
    const { rows } = await db.admin.query(
      'select count(*)::int as kept from public.occurrence_resolutions where owner_id = $1',
      [owner],
    )
    expect(rows[0].kept).toBe(4)
  })

  it('confirmar fija la fecha y el importe de una sola ocurrencia, que sigue pendiente', async () => {
    const id = await created()
    const before = await written()
    const confirm = (expectedOn: string, date: string, amount = clp(410_000n)) =>
      resolve(id, expectedOn, { state: 'confirmed', date, amount })
    unwrap(await confirm('2026-02-05', '2026-02-09'))
    const resolution = { state: 'confirmed', date: '2026-02-09', amount: clp(410_000n) }
    expect((await only()).resolved).toEqual([{ expectedOn: '2026-02-05', resolution }])
    expect(await written()).toEqual(before)
    expect(await confirm('2026-02-06', '2026-02-09')).toEqual(code('invalid_input'))
    expect(await confirm('2026-02-05', '2026-02-09', money('USD', 1n))).toEqual(code('unit_mismatch'))

    // Terminada, se sigue informando mientras falte el pago.
    unwrap(await resolve(id, '2026-01-05', { state: 'skipped', note: null }))
    unwrap(await end(id, '2026-02-28'))
    expect((await only()).resolved).toHaveLength(2)
    const entryId = await spend(410_000n)
    unwrap(await settle(id, '2026-02-05', entryId))
    expect((await planning()).recurrences).toEqual([])

    const request = { idempotency: manual(), recurrenceId: id, expectedOn: '2026-02-05' }
    for (const wrong of [{ date: null }, { amount: clp(0n) }, { amount: null }, { note: null }, { date: '2026-02-30' }])
      expect(await raw('resolve_occurrence', { ...request, resolution: { ...resolution, ...wrong } })).toBe(
        'invalid_input',
      )
    const decimal = (text: string) => text.replace('"scale":0', '"scale":0.0')
    expect(await rawText('resolve_occurrence', { ...request, resolution }, decimal)).toBe('invalid_input')
  })

  it('rechaza fechas que no son suyas y asientos que no corresponden', async () => {
    const id = await created()
    const entryId = await spend()
    expect(await settle(id, '2026-01-06', entryId)).toEqual(code('invalid_input'))
    expect(await settle(id, '2025-12-05', entryId)).toEqual(code('invalid_input'))
    expect(await settle(randomUUID(), '2026-01-05', entryId)).toEqual(code('not_found'))
    expect(await settle(id, '2026-01-05', randomUUID() as EntryId)).toEqual(code('not_found'))
    const income = await record(clpSingle('income', bank, 1n))
    expect(await settle(id, '2026-01-05', income)).toEqual(code('invalid_input'))
    const request = { idempotency: manual(), recurrenceId: id, expectedOn: '2026-01-05' }
    for (const resolution of [
      null,
      { state: 'other' },
      { state: 'settled' },
      { state: 'pending', note: null },
      { state: 'skipped' },
      { state: 'skipped', note: '' },
    ])
      expect(await raw('resolve_occurrence', { ...request, resolution })).toBe('invalid_input')
    await reverse(entryId)
    expect(await settle(id, '2026-01-05', entryId)).toEqual(code('already_reversed'))
  })

  it('revertir el asiento la deja pendiente', async () => {
    const id = await created()
    const entryId = await spend()
    unwrap(await settle(id, '2026-01-05', entryId))
    await reverse(entryId)
    expect((await only()).resolved).toEqual([])
    unwrap(await settle(id, '2026-01-05', await spend()))
    expect((await only()).resolved).toHaveLength(1)
  })

  it('un cambio de fechas libera el movimiento, que nunca cumple dos a la vez', async () => {
    const id = await created()
    const entryId = await spend()
    unwrap(await settle(id, '2026-03-05', entryId))
    unwrap(await recur({ startsOn: '2026-03-01', frequency: { period: 'month', every: 1, day: 20 } }, id))
    expect((await only()).resolved).toEqual([])
    unwrap(await settle(id, '2026-03-20', entryId))
    // Al volver al día 5 desde abril, el 20 de marzo sigue siendo suyo; desde marzo, vuelve a serlo el 5.
    unwrap(await recur({ startsOn: '2026-04-01' }, id))
    expect((await only()).resolved.map(({ expectedOn }) => expectedOn)).toEqual(['2026-03-20'])
    unwrap(await recur({ startsOn: '2026-03-01' }, id))
    expect((await only()).resolved.map(({ expectedOn }) => expectedOn)).toEqual(['2026-03-05'])
  })

  it('las fechas son las mismas que calcula el dominio', async () => {
    const date = fc.integer({ min: 0, max: 1_200 }).map((days) => addDays('2024-01-01', days))
    const frequency: fc.Arbitrary<Frequency> = fc.oneof(
      fc.record({ period: fc.constant('week' as const), every: fc.integer({ min: 1, max: 52 }) }),
      fc.record({
        period: fc.constant('month' as const),
        every: fc.integer({ min: 1, max: 14 }),
        day: fc.constantFrom(1, 5, 15, 28, 29, 30, 31),
      }),
    )
    const versions = fc.array(fc.record({ startsOn: date, frequency }), { minLength: 1, maxLength: 4 })
    const property = fc.asyncProperty(versions, fc.option(date), date, async (changes, endsOn, until) => {
      const [first, ...rest] = changes
      const id = await created(first)
      for (const change of rest) unwrap(await recur(change, id))
      if (endsOn !== null) unwrap(await end(id, endsOn))
      const { rows } = await db.admin.query(
        `select private.recurrence_terms_json(terms) as terms from private.recurrence_terms($1) terms`,
        [id],
      )
      const { rows: dates } = await db.admin.query(
        'select expected::text from private.occurrence_dates($1, $2) expected order by expected',
        [id, until],
      )
      const recurrence: Recurrence = { id, versions: rows.map((row) => row.terms), endsOn, resolved: [] }
      expect(dates.map(({ expected }) => expected)).toEqual(
        occurrencesOf(recurrence, until).map(({ expectedOn }) => expectedOn),
      )
    })
    await fc.assert(property, { numRuns: 60 })
  })
})

type GoalData = Pick<Goal, 'name' | 'target' | 'targetOn' | 'covers'>
const goal = (changes: Partial<GoalData> = {}): GoalData => ({
  ...{ name: 'Vacaciones', target: clp(1_000_000n), targetOn: '2027-01-01', covers: null },
  ...changes,
})
const open = { status: 'active', closedOn: null, reserves: [] }
const saveGoal = (changes: Partial<GoalData> = {}, goalId: string | null = null) =>
  ledger.planning.saveGoal({ idempotency: manual(), goalId, ...goal(changes) })
const newGoal = async (name: string) => unwrap(await saveGoal({ name })).goalId
const setStatus = (goalId: string, status: GoalStatus) =>
  ledger.planning.setGoalStatus({ idempotency: manual(), goalId, status })
const reserve = (goalId: string, minor: bigint, accountId = bank) =>
  ledger.planning.setReserve({ idempotency: manual(), goalId, accountId, amount: clp(minor) })

describe('metas y reservas', () => {
  it('crea y reemplaza los datos de una meta, con lo que cubre', async () => {
    const request = { idempotency: manual(), goalId: null, ...goal() }
    const { goalId } = unwrap(await ledger.planning.saveGoal(request))
    expect(unwrap(await ledger.planning.saveGoal(request))).toEqual({ outcome: 'replayed', goalId })
    expect((await planning()).goals).toEqual([{ id: goalId, ...goal(), ...open }])
    const rent = await created()
    for (const covers of [
      { kind: 'recurrence', recurrenceId: rent },
      { kind: 'debt', accountId: card },
    ] as const) {
      unwrap(await saveGoal({ covers, target: null, targetOn: null }, goalId))
      const expected = { id: goalId, ...goal({ covers, target: null, targetOn: null }), ...open }
      expect((await planning()).goals).toEqual([expected])
    }
    const missing = randomUUID()
    expect(await saveGoal({}, missing)).toEqual(code('not_found'))
    expect(await saveGoal({ name: 'x', covers: { kind: 'recurrence', recurrenceId: missing } })).toEqual(
      code('not_found'),
    )
    expect(await saveGoal({ name: 'x', covers: { kind: 'debt', accountId: missing as AccountId } })).toEqual(
      code('not_found'),
    )
    expect(await saveGoal({ name: 'x', covers: { kind: 'debt', accountId: bank } })).toEqual(code('invalid_input'))
    const salary = await created({ kind: 'income' })
    expect(await saveGoal({ name: 'x', covers: { kind: 'recurrence', recurrenceId: salary } })).toEqual(
      code('invalid_input'),
    )
    const direct = { ...request, idempotency: manual(), name: 'x' }
    for (const wrong of [{ covers: { kind: 'x' } }, { archived: false }, { status: 'active' }, { target: clp(0n) }])
      expect(await raw('save_goal', { ...direct, ...wrong })).toBe('invalid_input')
    expect(await rawText('save_goal', direct, (text) => text.replace('"scale":0', '"scale":0.0'))).toBe('invalid_input')
  })

  it('dos metas activas no comparten nombre', async () => {
    const first = await newGoal('Viaje')
    expect(await saveGoal({ name: 'VIAJE' })).toEqual(code('duplicated_name'))
    unwrap(await saveGoal({ name: 'viaje' }, first))
    unwrap(await setStatus(first, 'cancelled'))
    const second = await newGoal('Viaje')
    expect(await setStatus(first, 'active')).toEqual(code('duplicated_name'))
    unwrap(await setStatus(second, 'completed'))
    unwrap(await setStatus(first, 'active'))
    expect((await planning()).goals).toMatchObject([
      { id: first, name: 'viaje', status: 'active' },
      { id: second, name: 'Viaje', status: 'completed' },
    ])
  })

  it('completar o cancelar una meta libera sus reservas, con historial y sin escribir asientos', async () => {
    const savings = await openAccount(ledger, 'savings', 'CLP')
    for (const account of [bank, savings]) await record(clpSingle('income', account, 1_000n))
    const trip = await newGoal('Viaje')
    const home = await newGoal('Casa')
    unwrap(await reserve(trip, 600n))
    unwrap(await reserve(trip, 500n, savings))
    unwrap(await reserve(home, 300n))
    const before = await written()
    const current = async () => (await planning()).goals[0]
    const reserved = async () => unwrap(availabilityFrom(await planning())).reserved
    const history = async () => {
      const sql =
        'select account_id, amount::int from public.goal_reserves where goal_id = $1 order by account_id, version'
      const { rows } = await db.admin.query(sql, [trip])
      return [bank, savings].map((id) => rows.filter((row) => row.account_id === id).map((row) => row.amount))
    }
    expect(await reserved()).toMatchObject({ value: { minor: '1400' } })

    const request = { idempotency: manual(), goalId: trip, status: 'completed' as const }
    expect(unwrap(await ledger.planning.setGoalStatus(request))).toEqual({ outcome: 'created', goalId: trip })
    expect(unwrap(await ledger.planning.setGoalStatus(request)).outcome).toBe('replayed')
    const closed = { id: trip, ...goal({ name: 'Viaje' }), status: 'completed', closedOn: today, reserves: [] }
    expect(await current()).toEqual(closed)
    expect(await reserved()).toMatchObject({ value: { minor: '300' } })
    expect(await history()).toEqual([
      [600, 0],
      [500, 0],
    ])

    // Repetir el estado vigente no cambia nada, y una meta cerrada no se modifica ni recibe reservas.
    unwrap(await setStatus(trip, 'completed'))
    expect(await current()).toEqual(closed)
    expect(await saveGoal({ name: 'Viaje' }, trip)).toEqual(code('invalid_input'))
    for (const minor of [0n, 1n]) expect(await reserve(trip, minor)).toEqual(code('invalid_input'))
    unwrap(await setStatus(trip, 'cancelled'))
    expect(await current()).toEqual({ ...closed, status: 'cancelled' })

    // Reactivarla no recupera lo que tenía apartado.
    unwrap(await setStatus(trip, 'active'))
    expect(await current()).toEqual({ ...closed, ...open })
    unwrap(await reserve(trip, 200n))
    expect(await history()).toEqual([
      [600, 0, 200],
      [500, 0],
    ])
    expect(await written()).toEqual(before)

    expect(await setStatus(randomUUID(), 'completed')).toEqual(code('not_found'))
    for (const status of ['archived', null])
      expect(await raw('set_goal_status', { idempotency: manual(), goalId: trip, status })).toBe('invalid_input')
  })

  it('cerrar una meta mientras cambia su reserva nunca deja una historia contradictoria', async () => {
    await record(clpSingle('income', bank, 1_000n))
    const ledgers = await Promise.all([1, 2].map(async () => db.ledger(user(subject), await db.connect())))
    const [first, second] = ledgers as [typeof ledger, typeof ledger]
    for (let i = 0; i < 20; i++) {
      const goalId = await newGoal(`Meta ${i}`)
      unwrap(await reserve(goalId, 500n))
      const amount = clp(i % 2 === 0 ? 0n : 600n)
      const [changed, closed] = await Promise.all([
        first.planning.setReserve({ idempotency: manual(), goalId, accountId: bank, amount }),
        second.planning.setGoalStatus({ idempotency: manual(), goalId, status: 'cancelled' }),
      ])
      unwrap(closed)
      if (!changed.ok) expect(changed).toEqual(code('invalid_input'))
      await db.admin.query('select private.verify_ledger()')
    }
    expect((await planning()).goals.flatMap(({ reserves }) => reserves)).toEqual([])
  })

  it('una reserva es el total apartado, no un aporte, y no mueve dinero', async () => {
    await record(clpSingle('income', bank, 1_000n))
    const before = await written()
    const trip = await newGoal('Viaje')
    const home = await newGoal('Casa')
    const request = { idempotency: manual(), goalId: trip, accountId: bank, amount: clp(600n) }
    expect(unwrap(await ledger.planning.setReserve(request))).toEqual({ outcome: 'created', goalId: trip })
    expect(unwrap(await ledger.planning.setReserve(request)).outcome).toBe('replayed')
    unwrap(await reserve(trip, 600n))
    const reserves = async () => (await planning()).goals.map(({ reserves: own }) => own)
    expect(await reserves()).toEqual([[{ accountId: bank, amount: clp(600n) }], []])
    // Entre todas las metas no se aparta más de lo que hay.
    expect(await reserve(home, 401n)).toEqual(code('invalid_input'))
    unwrap(await reserve(home, 400n))
    expect(await reserve(trip, 601n)).toEqual(code('invalid_input'))
    expect(await written()).toEqual(before)
    expect(unwrap(await ledger.account(bank)).account.balance).toEqual({ state: 'known', value: clp(1_000n) })

    // Un gasto deja las reservas por sobre el saldo: no bajan solas y siempre se pueden reducir.
    await spend(700n)
    expect(await reserves()).toEqual([
      [{ accountId: bank, amount: clp(600n) }],
      [{ accountId: bank, amount: clp(400n) }],
    ])
    unwrap(await reserve(trip, 500n))
    expect(await reserve(trip, 501n)).toEqual(code('invalid_input'))
    unwrap(await reserve(trip, 0n))
    expect(await reserves()).toEqual([[], [{ accountId: bank, amount: clp(400n) }]])
  })

  it('solo en cuentas disponibles o de inversión, en su unidad y con saldo conocido', async () => {
    const id = await newGoal('Viaje')
    expect(await reserve(id, 1n, card)).toEqual(code('invalid_input'))
    expect(await reserve(id, 1n, randomUUID() as AccountId)).toEqual(code('not_found'))
    expect(await reserve(randomUUID(), 1n)).toEqual(code('not_found'))
    expect(await reserve(id, 1n, await openAccount(ledger, 'savings', 'CLP', false))).toEqual(code('balance_unknown'))
    const inDollars = { idempotency: manual(), goalId: id, accountId: bank, amount: money('USD', 0n) }
    expect(await ledger.planning.setReserve(inDollars)).toEqual(code('unit_mismatch'))
    const negative = { ...inDollars, amount: clp(-1n) }
    expect(await raw('set_reserve', negative)).toBe('invalid_input')
    const zero = { ...inDollars, amount: clp(0n) }
    expect(await rawText('set_reserve', zero, (text) => text.replace('"scale":0', '"scale":0.0'))).toBe('invalid_input')

    // Con la cuenta cerrada, lo reservado se puede liberar, pero no aumentar.
    const cash = await openAccount(ledger, 'cash', 'CLP')
    await record(clpSingle('income', cash, 10n))
    unwrap(await reserve(id, 10n, cash))
    await record(clpSingle('expense', cash, 10n))
    unwrap(await ledger.closeAccount({ idempotency: manual(), accountId: cash, closedOn: '2026-03-01' }))
    expect(await reserve(id, 11n, cash)).toEqual(code('account_closed'))
    unwrap(await reserve(id, 0n, cash))
  })
})

describe('calendarios de créditos', () => {
  const item = (number: number, dueOn: string, changes: Partial<LoanInstallment> = {}): LoanInstallment => ({
    ...{ number, dueOn, total: clp(100n) },
    breakdown: { principal: clp(80n), interest: clp(15n), fees: clp(2n), insurance: clp(3n) },
    ...changes,
  })
  const schedule = (accountId: AccountId, installments: LoanInstallment[]) => ({
    ...{ idempotency: manual(), accountId, asOf: '2026-01-10', source: 'issuer' as const, installments },
  })

  it('guarda el calendario completo y el nuevo reemplaza al anterior', async () => {
    const loan = await openAccount(ledger, 'consumer_loan', 'CLP')
    const request = schedule(loan, [item(7, '2026-02-05'), item(8, '2026-03-05', { breakdown: null })])
    expect(unwrap(await ledger.planning.setLoanSchedule(request))).toEqual({ outcome: 'created', accountId: loan })
    expect(unwrap(await ledger.planning.setLoanSchedule(request)).outcome).toBe('replayed')
    const { idempotency: _, ...saved } = request
    expect((await planning()).loans).toEqual([{ ...saved, settled: [] }])
    const { idempotency: __, ...next } = schedule(loan, [item(8, '2026-03-06')])
    unwrap(await ledger.planning.setLoanSchedule({ idempotency: manual(), ...next }))
    expect((await planning()).loans).toEqual([{ ...next, settled: [] }])
    expect(await written()).toEqual({ entries: 0, postings: 0 })
    const full = Array.from({ length: 600 }, (_, i) => item(i + 1, addDays('2026-01-01', 30 * i)))
    unwrap(await ledger.planning.setLoanSchedule(schedule(loan, full)))
    expect((await planning()).loans[0]?.installments).toHaveLength(600)
  })

  it('solo en un crédito abierto y en su unidad, con cuotas ordenadas que suman su total', async () => {
    const loan = await openAccount(ledger, 'mortgage', 'CLF')
    const set = (accountId: AccountId, items: LoanInstallment[]) =>
      ledger.planning.setLoanSchedule(schedule(accountId, items))
    for (const other of [bank, card]) expect(await set(other, [item(1, '2026-02-05')])).toEqual(code('invalid_input'))
    expect(await set(loan, [item(1, '2026-02-05')])).toEqual(code('unit_mismatch'))
    const plain = await openAccount(ledger, 'personal_loan', 'CLP')
    const wrong: object[][] = [
      [],
      [item(2, '2026-02-05'), item(1, '2026-03-05')],
      [item(1, '2026-03-05'), item(2, '2026-03-05')],
      [item(1, '2026-02-05'), item(1, '2026-03-05')],
      [item(0, '2026-02-05')],
      [item(1, '2026-02-05', { total: clp(99n) })],
      [item(1, '2026-02-05', { total: clp(0n), breakdown: null })],
      [{ ...item(1, '2026-02-05'), breakdown: { principal: clp(80n), interest: clp(20n), fees: clp(0n) } }],
      [{ ...item(1, '2026-02-05'), breakdown: {} }],
      [{ ...item(1, '2026-02-05'), other: 1 }],
    ]
    for (const installments of wrong)
      expect(await raw('set_loan_schedule', { ...schedule(plain, []), installments })).toBe('invalid_input')
    const request = schedule(plain, [item(1, '2026-02-05')])
    for (const [from, to] of [
      ['"scale":0', '"scale":0.0'],
      ['"number":1', '"number":1.0'],
    ] as const)
      expect(await rawText('set_loan_schedule', request, (text) => text.replace(from, to))).toBe('invalid_input')
    unwrap(await ledger.closeAccount({ idempotency: manual(), accountId: plain, closedOn: '2026-03-01' }))
    expect(await ledger.planning.setLoanSchedule(request)).toEqual(code('account_closed'))
    expect((await planning()).loans).toEqual([])
  })
})

describe('cuotas pagadas', () => {
  const pay = (loan: AccountId, minor = 100n) =>
    record(transfer('debt_payment', [bank, clp(minor)], [loan, clp(minor)]))
  const settleNumber = (accountId: AccountId, number: number, entryIds: EntryId[]) =>
    ledger.planning.settleLoanInstallment({ idempotency: manual(), accountId, number, entryIds })
  const settled = async () => (await planning()).loans[0]?.settled
  const schedule = (accountId: AccountId, numbers: number[]) => {
    const item = (number: number, i: number) => ({
      ...{ number, dueOn: addDays('2026-01-05', 30 * i), total: clp(100n), breakdown: null },
    })
    const reported = { accountId, asOf: '2026-01-10', source: 'issuer' as const, installments: numbers.map(item) }
    return ledger.planning.setLoanSchedule({ idempotency: manual(), ...reported })
  }
  let loan: AccountId
  beforeEach(async () => {
    loan = await openAccount(ledger, 'consumer_loan', 'CLP')
    unwrap(await schedule(loan, [1, 2, 3]))
  })

  it('dos vínculos simultáneos de la misma cuota con pagos y claves distintas: gana uno', async () => {
    const numbers = Array.from({ length: 10 }, (_, i) => i + 1)
    unwrap(await schedule(loan, numbers))
    const ledgers = await Promise.all([1, 2].map(async () => db.ledger(user(subject), await db.connect())))
    for (const number of numbers) {
      const entries = [await pay(loan), await pay(loan)]
      const results = await Promise.all(
        ledgers.map((own, i) =>
          own.planning.settleLoanInstallment({
            ...{ idempotency: manual(), accountId: loan, number, entryIds: [entries[i] as EntryId] },
          }),
        ),
      )
      const winner = results.findIndex((result) => result.ok)
      expect(results.filter((_, i) => i !== winner)).toEqual([code('already_resolved')])
      expect((await settled())?.[number - 1]).toEqual({ number, entryIds: [entries[winner]] })
    }
  })

  it('vincula sus pagos y un segundo pago no reemplaza al primero', async () => {
    const [first, second] = [await pay(loan, 60n), await pay(loan, 40n)]
    const before = await written()
    const request = { idempotency: manual(), accountId: loan, number: 2, entryIds: [first, second] }
    expect(unwrap(await ledger.planning.settleLoanInstallment(request))).toEqual({
      ...{ outcome: 'created', accountId: loan },
    })
    expect(unwrap(await ledger.planning.settleLoanInstallment(request)).outcome).toBe('replayed')
    expect(await settled()).toEqual([{ number: 2, entryIds: [first, second] }])
    unwrap(await settleNumber(loan, 2, [second, first]))
    for (const others of [[first], [await pay(loan)], [first, second, await pay(loan)]])
      expect(await settleNumber(loan, 2, others)).toEqual(code('already_resolved'))
    expect(await settleNumber(loan, 1, [first])).toEqual(code('invalid_input'))
    unwrap(await settleNumber(loan, 2, []))
    expect(await settled()).toEqual([])
    unwrap(await settleNumber(loan, 1, [first]))
    expect(await settled()).toEqual([{ number: 1, entryIds: [first] }])
    expect((await written()).entries).toBe(before.entries + 2)
  })

  it('solo con pagos vigentes a ese crédito y cuotas de su calendario', async () => {
    const paid = await pay(loan)
    const other = await openAccount(ledger, 'personal_loan', 'CLP')
    expect(await settleNumber(loan, 4, [paid])).toEqual(code('not_found'))
    expect(await settleNumber(other, 1, [])).toEqual(code('not_found'))
    expect(await settleNumber(loan, 1, [randomUUID() as EntryId])).toEqual(code('not_found'))
    expect(await settleNumber(loan, 1, [await pay(other)])).toEqual(code('invalid_input'))
    expect(await settleNumber(loan, 1, [await spend()])).toEqual(code('invalid_input'))
    const request = { idempotency: manual(), accountId: loan, number: 1 }
    for (const entryIds of [[paid, paid], null, Array(6).fill(paid), [paid.toUpperCase()]])
      expect(await raw('settle_loan_installment', { ...request, entryIds })).toBe('invalid_input')
    await reverse(paid)
    expect(await settleNumber(loan, 1, [paid])).toEqual(code('already_reversed'))
  })

  it('revertir un pago deja la cuota pendiente y libera a los demás', async () => {
    const [first, second] = [await pay(loan, 60n), await pay(loan, 40n)]
    unwrap(await settleNumber(loan, 1, [first, second]))
    await reverse(first)
    expect(await settled()).toEqual([])
    unwrap(await settleNumber(loan, 2, [second]))
    expect(await settled()).toEqual([{ number: 2, entryIds: [second] }])
  })

  it('un calendario nuevo conserva las cuotas pagadas', async () => {
    unwrap(await settleNumber(loan, 2, [await pay(loan)]))
    expect(await schedule(loan, [3, 4])).toEqual(code('invalid_input'))
    unwrap(await schedule(loan, [2, 3, 4]))
    expect((await settled())?.map(({ number }) => number)).toEqual([2])
    unwrap(await settleNumber(loan, 2, []))
    unwrap(await schedule(loan, [3, 4]))
  })
})

describe('horizonte', () => {
  it('un mes hasta que la persona elige otro', async () => {
    expect((await planning()).horizon).toBe(1)
    const request = { idempotency: manual(), horizon: 12 as const }
    expect(unwrap(await ledger.planning.setHorizon(request))).toEqual({ outcome: 'created', horizon: 12 })
    expect(unwrap(await ledger.planning.setHorizon(request))).toEqual({ outcome: 'replayed', horizon: 12 })
    expect((await planning()).horizon).toBe(12)
    unwrap(await ledger.planning.setHorizon({ idempotency: manual(), horizon: 3 }))
    expect((await planning()).horizon).toBe(3)
    for (const horizon of [2, 0, 25, null, '3'])
      expect(await raw('set_planning_horizon', { idempotency: manual(), horizon })).toBe('invalid_input')
    const direct = { idempotency: manual(), horizon: 6 }
    const decimal = (text: string) => text.replace('"horizon":6', '"horizon":6.0')
    expect(await rawText('set_planning_horizon', direct, decimal)).toBe('invalid_input')
  })
})

describe('lectura única', () => {
  it('sin datos entrega lo mismo que el resumen y las tarjetas, y nada planificado', async () => {
    const { overview, cards, ...planned } = await planning()
    const { generatedAt: _, ...expected } = unwrap(await ledger.overviewBasis())
    expect(overview).toMatchObject(expected)
    expect(cards).toEqual(unwrap(await ledger.cards.basis({ accountId: null })))
    expect(planned).toEqual({ horizon: 1, recurrences: [], loans: [], goals: [], movements: [] })
  })

  it('informa los movimientos recientes que nadie ha vinculado', async () => {
    const loan = await openAccount(ledger, 'consumer_loan', 'CLP')
    const on = (operation: RecordOperation, days: number) =>
      record({ ...operation, occurredOn: addDays(today, days), postedOn: addDays(today, days) })
    const salary = await on(clpSingle('income', bank, 1_000n), -92)
    await on(clpSingle('expense', bank, 1n), -93)
    const bought = await on(clpSingle('expense', card, 20n), -2)
    const charges = { interest: clp(10n), fees: null, insurance: null }
    const paid = await on(
      { ...transfer('debt_payment', [bank, clp(100n)], [loan, clp(90n)], [], clp(3n)), charges } as RecordOperation,
      -1,
    )
    await on(transfer('debt_payment', [bank, clp(20n)], [card, clp(20n)]), 0)
    const undone = await on(clpSingle('expense', bank, 5n), -1)
    unwrap(await ledger.reverse({ idempotency: manual(), entryId: undone, reversedOn: today, reason: 'Error' }))
    const movements = async () =>
      (await planning()).movements.map(({ entryId, kind, accountId, amount }) => [
        entryId,
        kind,
        accountId,
        amount.minor,
      ])
    const expected = [
      [paid, 'debt_payment', loan, '100'],
      [bought, 'expense', card, '20'],
      [salary, 'income', bank, '1000'],
    ]
    expect(await movements()).toEqual(expected)

    // Vinculado, ya no se propone; al deshacerlo, vuelve.
    const installments = [{ number: 1, dueOn: today, total: clp(100n), breakdown: null }]
    const schedule = { accountId: loan, asOf: today, source: 'manual' as const, installments }
    unwrap(await ledger.planning.setLoanSchedule({ idempotency: manual(), ...schedule }))
    const pay = (entryIds: EntryId[]) =>
      ledger.planning.settleLoanInstallment({ idempotency: manual(), accountId: loan, number: 1, entryIds })
    unwrap(await pay([paid]))
    const weekly = { period: 'week', every: 1 } as const
    const id = await created({ startsOn: addDays(today, -2), frequency: weekly, accountId: card })
    unwrap(await settle(id, addDays(today, -2), bought))
    expect(await movements()).toEqual([expected[2]])
    unwrap(await pay([]))
    unwrap(await resolve(id, addDays(today, -2), { state: 'pending' }))
    expect(await movements()).toEqual(expected)
  })

  it('el dominio calcula el dinero libre sin descontar dos veces', async () => {
    await record(clpSingle('income', bank, 1_000_000n))
    const start = addDays(today, 3)
    const weekly = { period: 'week', every: 52 } as const
    const rent = await created({ startsOn: start, frequency: weekly })
    await created({ kind: 'income', description: 'Sueldo', startsOn: start, frequency: weekly })
    const loan = await openAccount(ledger, 'consumer_loan', 'CLP')
    const installments = [{ number: 1, dueOn: start, total: clp(50_000n), breakdown: null }]
    const schedule = { accountId: loan, asOf: today, source: 'manual' as const, installments }
    unwrap(await ledger.planning.setLoanSchedule({ idempotency: manual(), ...schedule }))
    const covers = { kind: 'recurrence', recurrenceId: rent } as const
    const { goalId } = unwrap(await saveGoal({ name: 'Arriendo', covers }))
    unwrap(await reserve(goalId, 300_000n))
    const free = async () => unwrap(availabilityFrom(await planning()))
    expect(await free()).toMatchObject({
      liquid: { state: 'known', value: { minor: '1000000' } },
      reserved: { state: 'known', value: { minor: '300000' } },
      committed: { state: 'known', value: { minor: '450000' } },
      covered: { state: 'known', value: { minor: '300000' } },
      free: { state: 'known', value: { minor: '550000' } },
      expectedIncome: { state: 'known', value: { minor: '400000' } },
      unconfirmed: [],
    })
    // Pagado y vinculado, deja de estar comprometido: el dinero ya salió una vez.
    unwrap(await settle(rent, start, await spend(400_000n)))
    expect(await free()).toMatchObject({
      liquid: { value: { minor: '600000' } },
      committed: { value: { minor: '50000' } },
      free: { value: { minor: '250000' } },
    })
  })

  it('sus partes ven el mismo momento aunque se registren pagos mientras se lee', async () => {
    await record(clpSingle('income', bank, 1_000n))
    const reader = db.ledger(user(subject), await db.connect())
    const seen = new Set<string>()
    let writing = true
    const reads = (async () => {
      while (writing) {
        const { overview, cards } = unwrap(await reader.planning.basis())
        const position = overview.accounts.find(({ accountId }) => accountId === card)
        expect(cards[0]?.account).toEqual(position)
        seen.add(position?.quantity.minor ?? '')
      }
    })()
    for (let i = 0; i < 20; i++) await record(transfer('debt_payment', [bank, clp(1n)], [card, clp(1n)]))
    writing = false
    await reads
    expect(seen.size).toBeGreaterThan(1)
  })
})
