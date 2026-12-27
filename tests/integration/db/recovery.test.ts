import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  type AccountId,
  type EntryId,
  LinkSourceAccountRequestSchema,
  type Money,
  money,
  type PlanningBasis,
  type PostEntryRequest,
  ReceiveImportRequestSchema,
  recordReference,
} from '@/contracts'
import { buildOpening } from '@/domain/ledger'
import { exportData, restoreData } from '@/infrastructure/db/backup'
import { decryptBackup, encryptBackup, newBackupKey } from '@/infrastructure/db/encrypted-backup'
import {
  clpSingle,
  createCategory,
  createDatabase,
  DAY,
  manual,
  openAccount,
  openCaseAccounts,
  post,
  prepare,
  quote,
  refund,
  schemaVersion,
  single,
  type TestDatabase,
  transfer,
  UF,
  unwrap,
  user,
} from './harness'

/**
 * Ensayo de pérdida total: se pierden la base y Auth. Se restaura en una base nueva, donde las personas reciben otros
 * identificadores de Auth, y se autoriza cada vínculo.
 */
let lost: TestDatabase
let recovered: TestDatabase
let backup: string
const backupKey = newBackupKey()
let ana: string
let beto: string
let purchase: EntryId
let reported: Record<'december' | 'first' | 'corrected', string>
let retry: PostEntryRequest
let imported: Record<
  'born' | 'existing' | 'linked' | 'pending' | 'confirmed' | 'retried' | 'reopened' | 'connection',
  string
>
const LINK = { institutionId: 'banco-ejemplo', ref: '1111', unit: 'CLP' }

const CARD = {
  ...{ name: 'Tarjeta', institution: null, productKind: 'credit_card' as const, unit: 'CLP' as const },
  ...{ openedOn: '2026-01-01', fxQuotes: [] },
}

const everyMovement = {
  accountId: null,
  status: null,
  from: null,
  to: null,
  search: null,
  cursor: null,
  limit: 100,
} as const
// La hora de la lectura es lo único que cambia entre una y otra.
const planned = ({ overview: { generatedAt: _, ...overview }, ...basis }: PlanningBasis) => ({ ...basis, overview })
const snapshot = async (db: TestDatabase, subject: string) => ({
  accounts: unwrap(await db.ledger(user(subject)).accounts()),
  cards: unwrap(await db.ledger(user(subject)).cards.basis({ accountId: null })),
  movements: unwrap(await db.ledger(user(subject)).movements(everyMovement)),
  planning: planned(unwrap(await db.ledger(user(subject)).planning.basis())),
  imports: unwrap(await db.ledger(user(subject)).imports.basis()),
})
const relink = (owner: string, subject: string) =>
  recovered.admin.query('select private.relink_owner($1, $2, $3)', [owner, subject, 'Recuperación ensayada'])
const UNAUTHENTICATED = { ok: false, error: { code: 'unauthenticated' } }

/** Una historia con cada tipo de asiento: costo promedio, UF, traslado, devolución en otra moneda y cobertura. */
async function history(db: TestDatabase, subject: string) {
  const ledger = db.ledger(user(subject))
  const { opened } = await openCaseAccounts(ledger)
  const { bank, dollars, dollarSavings, mortgage } = opened
  const usd = (minor: bigint) => money('USD', minor)
  const record = async (operation: Parameters<typeof post>[1]) => unwrap(await post(ledger, operation)).entryId
  const buy = (rate: string, spent: bigint) =>
    transfer('own_transfer', [bank, money('CLP', spent)], [dollars, usd(10_000n)], [quote('USD', rate)])
  await record(clpSingle('income', bank, 1_000_000n))
  await record(buy('900', 90_000n))
  await record(buy('1000', 100_000n))
  await record(transfer('own_transfer', [dollars, usd(5_000n)], [dollarSavings, usd(5_000n)]))
  const spent = await record(single('expense', dollars, usd(3_000n), [quote('USD', '990')]))
  await record(refund(bank, money('CLP', 15_000n), spent, [], usd(1_500n)))
  await record(single('expense', mortgage, money('CLF', 10_000n), [UF]))
  // Un saldo desconocido y otro con asiento de apertura: lo que se declaró al abrir también es parte de la historia.
  await record(clpSingle('income', await openAccount(ledger, 'savings', 'CLP', false), 5_000n))
  const declared = {
    idempotency: manual(),
    name: 'Con apertura',
    institution: 'Banco sintético',
    productKind: 'demand' as const,
    unit: 'USD' as const,
    openedOn: DAY,
    openingBalance: usd(700n),
    fxQuotes: [quote('USD', '950')],
  }
  unwrap(await ledger.openAccount(unwrap(buildOpening(declared, 'CLP'))))
  // Aperturas declaradas después, con saldo y en cero, y una cuenta cerrada.
  const later = async (name: string, balance: Money) => {
    const account = { name, institution: null, productKind: 'demand' as const, unit: 'USD' as const, openedOn: DAY }
    const created = await ledger.openAccount({ idempotency: manual(), account, opening: null, openingKnown: false })
    const { accountId } = unwrap(created)
    await record(single('income', accountId, usd(200n), [quote('USD', '950')]))
    await record(single('expense', accountId, usd(200n), [quote('USD', '950')]))
    const { opening } = unwrap(buildOpening({ ...declared, openingBalance: balance }, 'CLP'))
    const postings = opening?.postings.map((posting) =>
      posting.account.kind === 'opening'
        ? { ...posting, account: { kind: 'account' as const, id: accountId } }
        : posting,
    )
    const request = { idempotency: manual(), accountId, opening: opening && { ...opening, postings: postings ?? [] } }
    unwrap(await ledger.recordOpening(request))
    await record(single('income', accountId, usd(300n), [quote('USD', '960')]))
    return accountId
  }
  await later('Apertura posterior', usd(900n))
  const closed = await later('Apertura posterior en cero', usd(0n))
  await record(single('expense', closed, usd(300n), [quote('USD', '970')]))
  unwrap(await ledger.closeAccount({ idempotency: manual(), accountId: closed, closedOn: '2026-02-01' }))
  return { ledger, bank }
}

/** Una recurrencia con dos versiones y término, una meta que la cubre con su reserva, otra archivada y un crédito. */
async function schedule(ledger: ReturnType<TestDatabase['ledger']>, bank: AccountId, visa: AccountId) {
  const { planning } = ledger
  const key = () => ({ idempotency: manual() })
  const terms = {
    ...{ kind: 'expense' as const, description: 'Arriendo', accountId: bank, categoryId: null, unit: 'CLP' as const },
    ...{ expected: { kind: 'fixed' as const, amount: money('CLP', 5_000n) }, toleranceDays: 3 },
    ...{ frequency: { period: 'month' as const, every: 1, day: 31 }, startsOn: '2026-01-01' },
  }
  const { recurrenceId } = unwrap(await planning.saveRecurrence({ ...key(), recurrenceId: null, ...terms }))
  const weekly = { frequency: { period: 'week' as const, every: 2 }, startsOn: '2026-03-01', description: 'Aseo' }
  unwrap(await planning.saveRecurrence({ ...key(), recurrenceId, ...terms, ...weekly }))
  unwrap(await planning.endRecurrence({ ...key(), recurrenceId, endsOn: '2026-06-30' }))
  const entryId = unwrap(await post(ledger, clpSingle('expense', bank, 5_000n))).entryId
  for (const [expectedOn, resolution] of [
    ['2026-01-31', { state: 'settled', entryId }],
    ['2026-02-28', { state: 'skipped', note: 'Mes gratis' }],
    ['2026-03-01', { state: 'confirmed', date: '2026-03-04', amount: money('CLP', 5_200n) }],
  ] as const)
    unwrap(await planning.resolveOccurrence({ ...key(), recurrenceId, expectedOn, resolution }))
  const goal = { target: money('CLP', 70_000n), targetOn: '2026-12-31' }
  const { goalId } = unwrap(
    await planning.saveGoal({
      ...key(),
      goalId: null,
      name: 'Fondo',
      covers: { kind: 'recurrence', recurrenceId },
      ...goal,
    }),
  )
  unwrap(await planning.setReserve({ ...key(), goalId, accountId: bank, amount: money('CLP', 4_000n) }))
  const old = { name: 'Pasada', covers: { kind: 'debt' as const, accountId: visa }, ...goal }
  const past = unwrap(await planning.saveGoal({ ...key(), goalId: null, ...old })).goalId
  const setAside = async (minor: bigint) =>
    unwrap(await planning.setReserve({ ...key(), goalId: past, accountId: bank, amount: money('CLP', minor) }))
  await setAside(1_500n)
  for (const status of ['completed', 'active', 'cancelled'] as const) {
    unwrap(await planning.setGoalStatus({ ...key(), goalId: past, status }))
    if (status === 'active') await setAside(0n)
  }
  const accountId = await openAccount(ledger, 'consumer_loan', 'CLP')
  const breakdown = {
    principal: money('CLP', 900n),
    interest: money('CLP', 80n),
    fees: money('CLP', 5n),
    insurance: money('CLP', 15n),
  }
  const installments = [
    { number: 4, dueOn: '2026-02-05', total: money('CLP', 1_000n), breakdown },
    { number: 5, dueOn: '2026-03-05', total: money('CLP', 1_000n), breakdown: null },
  ]
  unwrap(await planning.setLoanSchedule({ ...key(), accountId, asOf: '2026-01-10', source: 'issuer', installments }))
  const { principal, ...charges } = breakdown
  const paid = { ...transfer('debt_payment', [bank, money('CLP', 1_000n)], [accountId, principal]), charges }
  const entryIds = [unwrap(await post(ledger, paid)).entryId]
  unwrap(await planning.settleLoanInstallment({ ...key(), accountId, number: 4, entryIds }))
  unwrap(await planning.setHorizon({ ...key(), horizon: 6 }))
}

/** Un documento con cada situación, otro que respalda el mismo asiento, una regla con dos versiones y tres turnos. */
async function importing(ledger: ReturnType<TestDatabase['ledger']>, bank: AccountId, visa: AccountId) {
  const { imports } = ledger
  const movement = (key: string, amount: bigint) => ({
    key,
    content: {
      type: 'movement',
      movement: {
        ...{ externalId: null, occurredOn: '2026-01-15', postedOn: '2026-01-16', direction: 'out' },
        ...{ amount: money('CLP', amount), original: null, description: `Comercio ${key}`, nature: 'purchase' },
        ...{ installment: null, locator: 'fila' },
      },
    },
  })
  const bill = { closingOn: '2026-03-20', dueOn: '2026-04-05', total: money('CLP', 7_777n), minimum: null }
  const receive = async (channel: 'file' | 'email', sections: object[]) =>
    unwrap(
      await imports.receive(
        ReceiveImportRequestSchema.parse({
          ...{ connection: { channel, provider: 'ejemplo' }, institutionId: 'banco-ejemplo', adapterVersion: 1 },
          ...{ sourceId: `banco-ejemplo.${channel}`, document: { key: channel, name: channel, issuedOn: null } },
          ...{ sections, notices: [] },
        }),
      ),
    )
  const account = (ref: string, kind: string) => ({ ref, unit: 'CLP', products: [kind] })
  const rows = ['a', 'b', 'c', 'd', 'e', 'f'].map((key, index) => movement(key, 101n + BigInt(index)))
  const { connectionId } = await receive('file', [
    { account: account('1111', 'checking'), accountId: null, records: rows },
    {
      ...{ account: account('2222', 'credit_card'), accountId: visa },
      records: [movement('g', 900n), { key: 'estado', content: { type: 'statement', statement: bill } }],
    },
  ])
  const ids = unwrap(await imports.basis()).pending.map(({ id }) => id)
  const id = (index: number) => ids[index] as string
  unwrap(await imports.linkAccount(LinkSourceAccountRequestSchema.parse({ ...LINK, accountId: bank })))
  const key = (index: number, attempt = 1) => ({
    ...{ source: 'file' as const, connectionId, reference: recordReference(id(index), attempt) },
  })
  const confirm = async (index: number, attempt = 1) => {
    const operation = { ...clpSingle('expense', bank, 101n + BigInt(index)), idempotency: key(index, attempt) }
    return unwrap(await post(ledger, operation)).entryId
  }
  const born = await confirm(0)
  const undone = await confirm(1)
  unwrap(await ledger.reverse({ idempotency: manual(), entryId: undone, reversedOn: '2026-02-01', reason: 'Error' }))
  await confirm(1, 2)
  const existing = unwrap(await post(ledger, clpSingle('expense', bank, 103n))).entryId
  unwrap(await imports.resolve({ action: 'link', recordId: id(2), entryId: existing }))
  unwrap(await imports.resolve({ action: 'dismiss', recordId: id(3), note: 'Repetido' }))
  unwrap(await imports.resolve({ action: 'dismiss', recordId: id(4), note: null }))
  unwrap(await imports.resolve({ action: 'reopen', recordId: id(4) }))
  unwrap(await ledger.cards.recordStatement({ idempotency: key(7), accountId: visa, ...bill }))
  await receive('email', [{ account: account('1111', 'checking'), accountId: null, records: [movement('a', 101n)] }])
  const notice = unwrap(await imports.basis()).pending.at(-1)?.id ?? ''
  unwrap(await imports.resolve({ action: 'link', recordId: notice, entryId: born }))
  const rule = { direction: null, institutionId: null, accountId: null, enabled: true }
  const categoryId = await createCategory(ledger, 'Importada')
  const first = { idempotency: manual(), ruleId: null, contains: 'Comercio', categoryId, ...rule }
  const { ruleId } = unwrap(await imports.saveRule(first))
  unwrap(await imports.saveRule({ ...first, idempotency: manual(), ruleId, contains: 'Comercio a' }))
  const turn = async () =>
    unwrap(await imports.startSync({ connection: { channel: 'email', provider: 'ejemplo' } })).syncId
  const read = { cursor: 'punto-1', gap: { from: '2026-01-01', to: '2026-01-02' }, ignored: 2, unreadable: 0 }
  unwrap(await imports.finishSync({ result: 'completed', syncId: await turn(), ...read }))
  unwrap(await imports.finishSync({ result: 'failed', syncId: await turn(), reason: 'unavailable' }))
  // A mano sí se puede registrar algo anterior a la apertura de la cuenta.
  const early = { occurredOn: '2025-12-30', postedOn: '2025-12-30', idempotency: manual('antes-de-abrir') }
  unwrap(await post(ledger, { ...clpSingle('expense', bank, 105n), ...early }))
  const records = { linked: id(2), pending: id(6), confirmed: id(0), retried: id(1), reopened: id(4) }
  imported = { born, existing, connection: connectionId, ...records }
}

beforeAll(async () => {
  lost = await createDatabase()
  recovered = await createDatabase()
  ana = await lost.provision('auth-ana')
  beto = await lost.provision('auth-beto')
  await lost.publish(UF)
  await history(lost, 'auth-beto')
  const { ledger, bank } = await history(lost, 'auth-ana')
  retry = unwrap(
    await prepare(ledger, { ...clpSingle('expense', bank, 15_990n), idempotency: manual('antes-del-desastre') }),
  )
  purchase = unwrap(await ledger.post(retry)).entryId
  const splits = [{ categoryId: await createCategory(ledger, 'Ñandú «100%»'), amount: money('CLP', 15_990n) }]
  unwrap(await ledger.classify({ idempotency: manual(), entryId: purchase, splits }))
  unwrap(await ledger.reverse({ idempotency: manual(), entryId: purchase, reversedOn: '2026-02-01', reason: 'Error' }))
  unwrap(await ledger.enqueue({ operation: clpSingle('expense', bank as AccountId, 1n), reason: 'fx_missing' }))
  const { accountId: visa } = unwrap(
    await ledger.openAccount(
      unwrap(buildOpening({ ...CARD, idempotency: manual(), openingBalance: money('CLP', 0n) }, 'CLP')),
    ),
  )
  const bought = unwrap(await post(ledger, clpSingle('expense', visa, 90_000n))).entryId
  const terms = { effectiveFrom: '2026-01-01', creditLimit: money('CLP', 800_000n), closingDay: 20, dueDay: null }
  unwrap(await ledger.cards.setTerms({ idempotency: manual(), accountId: visa, ...terms }))
  const statement = { closingOn: '2026-01-20', dueOn: '2026-02-05', total: money('CLP', 30_000n), minimum: null }
  unwrap(await ledger.cards.recordStatement({ idempotency: manual(), accountId: visa, ...statement }))
  const plan = { count: 3, interest: 'none' as const, firstClosingOn: '2026-01-20' }
  unwrap(await ledger.cards.setInstallmentPlan({ idempotency: manual(), entryId: bought, ...plan }))
  const settled = transfer('debt_payment', [bank, money('CLP', 700n)], [visa, money('CLP', 700n)])
  const { entryId } = unwrap(await post(ledger, { ...settled, postedOn: '2026-01-20' }))
  const report = async (changes: object) =>
    unwrap(await ledger.cards.recordStatement({ idempotency: manual(), accountId: visa, ...statement, ...changes }))
      .statementId
  const answer = async (given: 'included' | 'excluded') =>
    unwrap(await ledger.cards.answerClosingPayment({ idempotency: manual(), entryId, answer: given }))
  const december = await report({ closingOn: '2025-12-20', dueOn: '2026-01-05' })
  const first = await report({})
  await answer('excluded')
  reported = { december, first, corrected: await report({ total: money('CLP', 30_100n) }) }
  await answer('included')
  await schedule(ledger, bank, visa)
  await importing(ledger, bank, visa)
  const discarded = { operation: clpSingle('expense', bank, 3n), reason: 'fx_missing' }
  const { reviewId } = unwrap(await ledger.enqueue(discarded))
  unwrap(await ledger.resolve({ action: 'dismiss', reviewId, note: 'Duplicada' }))
  // Una publicación corregida después no invalida los asientos que ya la usaron.
  await lost.publish({ ...UF, rate: '40001', reference: 'Corrección sintética' })
  const discardedAccount = await openAccount(ledger, 'checking', 'CLP')
  unwrap(await ledger.deleteUnusedAccount({ idempotency: manual(), accountId: discardedAccount }))
  const discardedWithEntries = await openAccount(ledger, 'checking', 'CLP')
  unwrap(await post(ledger, clpSingle('income', discardedWithEntries, 321n)))
  unwrap(await ledger.deleteIsolatedAccount({ idempotency: manual(), accountId: discardedWithEntries }))

  await lost.admin.query('insert into public.space_preferences(owner_id) values($1),($2)', [ana, beto])
  backup = decryptBackup(encryptBackup(await exportData(lost.admin, schemaVersion()), backupKey), backupKey)
})
afterAll(async () => {
  await lost.drop()
  await recovered.drop()
})

it('un rol que no puede ver todas las filas recibe un error, no un respaldo incompleto', async () => {
  const db = await createDatabase()
  await db.provision('auth-ana')
  await db.admin.query('grant select on all tables in schema public, private to authenticated')
  await db.api.query('set role authenticated')
  await expect(exportData(db.api, schemaVersion())).rejects.toThrow(/row-level security/)
  await db.drop()
})

describe('restauración', () => {
  it('rechaza un respaldo alterado, incompleto o de otro esquema sin escribir nada', async () => {
    const altered = backup.replace('"amount": -15990', '"amount": -15991')
    expect(altered).not.toBe(backup)
    await expect(restoreData(recovered.admin, altered, schemaVersion())).rejects.toThrow(/alterado/)
    const partial = backup.split('\n').slice(0, -1).join('\n')
    await expect(restoreData(recovered.admin, partial, schemaVersion())).rejects.toThrow(/incompleto/)
    await expect(restoreData(recovered.admin, backup, 'otra.sql')).rejects.toThrow(/esquema/)
    expect((await recovered.admin.query('select from public.owners')).rowCount).toBe(0)
  })

  // Con las huellas rehechas y partidas que suman cero, solo la historia contable delata el cambio.
  type Row = Record<string, unknown>
  const where = (match: Row, change: Row) => (rows: string) => {
    const find = Object.entries(match).map(([key, value]) => `"${key}": ${JSON.stringify(value)}`)
    // Recorre objetos sin convertir sus importes a number ni usar patrones anidados.
    let start = 0
    let depth = 0
    let quoted = false
    let escaped = false
    for (let at = 0; at < rows.length; at++) {
      const char = rows[at]
      if (quoted) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') quoted = false
        continue
      }
      if (char === '"') quoted = true
      else if (char === '{') {
        if (depth === 0) start = at
        depth++
      } else if (char === '}' && --depth === 0) {
        const row = rows.slice(start, at + 1)
        if (!find.every((text) => row.includes(text))) continue
        const changed = Object.entries(change).reduce(
          (text, [key, value]) => text.replace(new RegExp(`"${key}": (?:"[^"]*"|[^,}]+)`), `"${key}": ${value}`),
          row,
        )
        if (changed === row) throw new Error('la alteración no cambió su fila')
        return rows.slice(0, start) + changed + rows.slice(at + 1)
      }
    }
    throw new Error('la alteración no encontró su fila')
  }
  const moved = (from: number, to: number) => (rows: string) =>
    rows.replace(`"status_version": ${from}`, `"status_version": ${to}`)
  const DEBT = { product_kind: '"mortgage"', class: '"liability"' }
  const DECLARED = { name: 'Con apertura' }
  it.each<[string, string, (rows: string) => string]>([
    ['una tasa', 'public.postings', where({ fx_rate: 990 }, { fx_rate: 991 })],
    ['la fecha de una cotización', 'public.postings', where({ fx_rate: 990 }, { fx_date: '"2026-01-14"' })],
    ['la procedencia de una cotización', 'public.postings', where({ fx_rate: 990 }, { fx_source: '"manual"' })],
    ['un traslado sin su marca', 'public.postings', where({ valuation: 'carryover' }, { valuation: 'null' })],
    ['la descripción de un asiento', 'public.journal_entries', where({ kind: 'income' }, { description: '"Otra"' })],
    ['la fecha contable', 'public.journal_entries', where({ kind: 'income' }, { posted_on: '"2026-01-20"' })],
    ['el motivo de una reversión', 'public.journal_entries', where({ kind: 'reversal' }, { description: '"Otro"' })],
    ['el orden de los asientos', 'public.journal_entries', where({ number: 8 }, { number: 80 })],
    ['el resultado de un comando', 'private.commands', where({ name: 'reverse_journal_entry' }, { name: '"otro"' })],
    [
      'una apertura omitida',
      'private.commands',
      (rows) => rows.replace('"openingEntryId": null', `"openingEntryId": "${ana}"`),
    ],
    ['una apertura desconocida', 'public.accounts', where({ opening_known: false }, { opening_known: 'true' })],
    ['la clase de una cuenta', 'public.accounts', where({ opening_known: false }, DEBT)],
    [
      'la clase y la apertura de una cuenta',
      'public.accounts',
      where({ opening_known: false }, { ...DEBT, opening_known: 'true' }),
    ],
    ['una apertura conocida', 'public.accounts', where({ product_kind: 'checking' }, { opening_known: 'false' })],
    ['una cuenta con apertura', 'public.accounts', where(DECLARED, { product_kind: '"savings"' })],
    ['el nombre de una cuenta', 'public.accounts', where(DECLARED, { name: '"Otra"' })],
    ['la institución de una cuenta', 'public.accounts', where(DECLARED, { institution: 'null' })],
    ['la fecha de una cuenta', 'public.accounts', where({ opening_known: false }, { opened_on: '"2026-01-02"' })],
    ['la cuenta que creó un comando', 'private.commands', where({ name: 'open_account' }, { accountId: `"${ana}"` })],
    ['una publicación usada por un asiento', 'public.official_quotes', where({ rate: 40000 }, { rate: 40002 })],
    ['una división', 'public.classification_splits', (rows) => rows.replace('"amount": 15990', '"amount": 15989')],
    [
      'el momento de un saldo inicial en cero',
      'public.opening_declarations',
      (rows) => rows.replace(/"since": \d+/, '"since": 1'),
    ],
    [
      'un saldo inicial en cero futuro',
      'public.opening_declarations',
      (rows) => rows.replace(/"since": \d+/, '"since": 900'),
    ],
    ['un saldo inicial en cero omitido', 'public.opening_declarations', () => '[]'],
    [
      'una apertura posterior atribuida a la creación',
      'private.commands',
      where({ name: 'record_opening' }, { name: '"open_account"' }),
    ],
    ['la fecha de un cierre', 'public.accounts', where({ closed_on: '2026-02-01' }, { closed_on: '"2026-02-02"' })],
    ['un cierre omitido', 'public.accounts', where({ closed_on: '2026-02-01' }, { closed_on: 'null' })],
    ['un cierre sin comando', 'public.accounts', where(DECLARED, { closed_on: '"2026-02-01"' })],
    ['un cupo', 'public.card_terms', (rows) => rows.replace('"credit_limit": 800000', '"credit_limit": 800001')],
    ['un estado de cuenta', 'public.card_statements', (rows) => rows.replace('"total": 30000', '"total": 29999')],
    ['el número de cuotas', 'public.installment_plans', (rows) => rows.replace('"count": 3', '"count": 4')],
    [
      'la respuesta sobre un pago',
      'public.closing_payment_answers',
      (rows) => rows.replace('"excluded"', '"included"'),
    ],
    ['una respuesta omitida', 'public.closing_payment_answers', () => '[]'],
    [
      'el cierre de una respuesta',
      'public.closing_payment_answers',
      (rows) => rows.replace(reported.first, reported.december),
    ],
    [
      'la versión que se vio al responder',
      'public.closing_payment_answers',
      (rows) =>
        rows.replace(/"statement_id": "([^"]+)"/g, (_, id) => {
          return `"statement_id": "${id === reported.first ? reported.corrected : reported.first}"`
        }),
    ],
    ['un plan de cuotas omitido', 'public.installment_plans', () => '[]'],
    [
      'el importe de una recurrencia',
      'public.recurrence_versions',
      (rows) => rows.replace('"amount": 5000', '"amount": 5001'),
    ],
    ['el día de una recurrencia', 'public.recurrence_versions', (rows) => rows.replace('"day": 31', '"day": 30')],
    ['el tipo de una recurrencia', 'public.recurrences', (rows) => rows.replace('"expense"', '"income"')],
    ['el término de una recurrencia', 'public.recurrence_ends', (rows) => rows.replace('2026-06-30', '2026-07-30')],
    ['un término omitido', 'public.recurrence_ends', () => '[]'],
    [
      'la ocurrencia que cumple un movimiento',
      'public.occurrence_resolutions',
      (rows) => rows.replace('2026-01-31', '2026-03-01'),
    ],
    ['un importe confirmado', 'public.occurrence_resolutions', (rows) => rows.replace('5200', '5201')],
    ['una ocurrencia resuelta omitida', 'public.occurrence_resolutions', () => '[]'],
    ['el objetivo de una meta', 'public.goal_versions', (rows) => rows.replace('"target": 70000', '"target": 70001')],
    ['el estado de una meta', 'public.goal_statuses', (rows) => rows.replace('"cancelled"', '"completed"')],
    [
      'la fecha en que se cerró',
      'public.goal_statuses',
      (rows) => rows.replace(/"closed_on": "[^"]+"/, '"closed_on": "2026-01-01"'),
    ],
    ['un estado omitido', 'public.goal_statuses', () => '[]'],
    ['una reserva liberada', 'public.goal_reserves', (rows) => rows.replace('"amount": 0', '"amount": 1')],
    [
      'una liberación omitida',
      'public.goal_reserves',
      (rows) => JSON.stringify(JSON.parse(rows).filter(({ amount }: { amount: number }) => amount > 0)),
    ],
    ['el estado de meta de una reserva', 'public.goal_reserves', moved(0, 1)],
    ['el cierre de una liberación', 'public.goal_reserves', moved(1, 0)],
    ['el orden de reservas y cierres', 'public.goal_reserves', moved(2, 0)],
    ['una reserva', 'public.goal_reserves', (rows) => rows.replace('"amount": 4000', '"amount": 3999')],
    ['una reserva omitida', 'public.goal_reserves', () => '[]'],
    [
      'el desglose de una cuota',
      'public.loan_installments',
      (rows) => rows.replace('"interest": 80', '"interest": 70').replace('"principal": 900', '"principal": 910'),
    ],
    ['el vencimiento de una cuota', 'public.loan_installments', (rows) => rows.replace('2026-03-05', '2026-03-06')],
    [
      'el interés de una cuota pagada',
      'public.journal_entries',
      (rows) => rows.replace('"interest": {"unit": "CLP", "minor": "80"', '"interest": {"unit": "CLP", "minor": "81"'),
    ],
    ['la cuota pagada', 'public.loan_settlements', (rows) => rows.replace('"number": 4', '"number": 5')],
    ['los pagos de una cuota omitidos', 'public.loan_settlement_entries', () => '[]'],
    ['el horizonte', 'public.planning_horizons', (rows) => rows.replace('"months": 6', '"months": 12')],
    ['el calendario de un crédito sin cuotas', 'public.loan_installments', () => '[]'],
    ['un documento importado', 'public.import_batches', (rows) => rows.replace('"known": 0', '"known": 1')],
    ['las decisiones omitidas', 'public.import_decisions', () => '[]'],
    [
      'el importe de un registro pendiente',
      'public.import_records',
      (rows) => rows.replace('"minor": "106"', '"minor": "107"'),
    ],
    [
      'un registro omitido',
      'public.import_records',
      (rows) => JSON.stringify(JSON.parse(rows).filter(({ id }: { id: string }) => id !== imported.pending)),
    ],
    ['el asiento vinculado', 'public.import_decisions', (rows) => rows.replace(imported.existing, imported.born)],
    ['una decisión', 'public.import_decisions', (rows) => rows.replace('"action": "reopen"', '"action": "dismiss"')],
    [
      'una decisión sobre un registro confirmado',
      'public.import_decisions',
      (rows) => {
        const decisions = JSON.parse(rows).map((row: { record_id: string; version: number }) =>
          row.record_id === imported.linked && row.version === 2 ? { ...row, record_id: imported.confirmed } : row,
        )
        return JSON.stringify(decisions)
      },
    ],
    [
      'el intento de un registro',
      'private.commands',
      (rows) => rows.replace(recordReference(imported.retried, 2), recordReference(imported.retried, 3)),
    ],
    [
      'un asiento anterior a la apertura atribuido a un documento',
      'private.commands',
      (rows) =>
        JSON.stringify(
          JSON.parse(rows).map((row: { reference: string }) => {
            if (row.reference !== 'antes-de-abrir') return row
            const reference = recordReference(imported.reopened, 1)
            return { ...row, source: 'file', connection_id: imported.connection, reference }
          }),
        ),
    ],
    ['el texto de una regla', 'public.category_rules', (rows) => rows.replace('"Comercio a"', '"Comercio b"')],
    ['la versión de un vínculo', 'public.source_links', (rows) => rows.replace('"version": 1', '"version": 2')],
    ['el orden de los turnos', 'public.sync_runs', (rows) => rows.replace('"number": 2', '"number": 3')],
    ['una operación en revisión', 'public.reviews', (rows) => rows.replace('"minor": "1"', '"minor": "2"')],
  ])('rechaza un respaldo coherente con %s alterada', async (_, table, change) => {
    const [head = '', ...contents] = backup.split('\n')
    const manifest = JSON.parse(head)
    const index = manifest.tables.findIndex(({ name }: { name: string }) => name === table)
    const altered = change(contents[index] as string)
    expect(altered).not.toBe(contents[index])
    // PostgreSQL fija el orden y la forma del texto: así la huella y la comparación posterior también coinciden.
    const { rows } = await lost.admin.query(
      `select coalesce(jsonb_agg(item order by item::text collate "C"), '[]')::text as content from jsonb_array_elements($1::jsonb) item`,
      [altered],
    )
    contents[index] = rows[0].content
    manifest.tables[index].sha256 = createHash('sha256').update(rows[0].content).digest('hex')
    const forged = [JSON.stringify(manifest), ...contents].join('\n')
    await expect(restoreData(recovered.admin, forged, schemaVersion())).rejects.toMatchObject({ code: 'XX001' })
    expect((await recovered.admin.query('select from public.owners')).rowCount).toBe(0)
  })

  it('deja una copia idéntica en una base vacía', async () => {
    await restoreData(recovered.admin, backup, schemaVersion())
    expect(await exportData(recovered.admin, schemaVersion())).toBe(backup)
  })

  it('no sobrescribe una base con datos', async () => {
    await expect(restoreData(recovered.admin, backup, schemaVersion())).rejects.toThrow(/ya tiene datos/)
  })

  it('las identidades nuevas no tienen acceso hasta autorizarlas, y solo al propietario que corresponde', async () => {
    expect(await recovered.ledger(user('auth-ana-nueva')).accounts()).toEqual(UNAUTHENTICATED)
    await relink(ana, 'auth-ana-nueva')
    expect(await snapshot(recovered, 'auth-ana-nueva')).toEqual(await snapshot(lost, 'auth-ana'))
    expect(await recovered.ledger(user('auth-ana')).accounts()).toEqual(UNAUTHENTICATED)
    expect(await recovered.ledger(user('auth-beto-nuevo')).accounts()).toEqual(UNAUTHENTICATED)
  })

  it('una identidad no puede quedar vinculada a dos propietarios y el intento no revoca nada', async () => {
    await expect(relink(beto, 'auth-ana-nueva')).rejects.toThrow(/identity_links_active_subject/)
    expect(await snapshot(recovered, 'auth-beto')).toEqual(await snapshot(lost, 'auth-beto'))
    await expect(relink('00000000-0000-4000-8000-000000000000', 'auth-x')).rejects.toThrow('not_found')
  })

  it('conserva la idempotencia, las reversiones y la inmutabilidad', async () => {
    const ledger = recovered.ledger(user('auth-ana-nueva'))
    expect(unwrap(await ledger.post(retry))).toEqual({ outcome: 'replayed', entryId: purchase })
    const again = { idempotency: manual(), entryId: purchase, reversedOn: '2026-03-01', reason: 'Otra vez' }
    expect(await ledger.reverse(again)).toMatchObject({ error: { code: 'already_reversed' } })
    await expect(recovered.admin.query('delete from public.postings')).rejects.toThrow(/inmutable/)
    const { accountId } = retry.draft.intent as { accountId: AccountId }
    expect(unwrap(await post(ledger, clpSingle('expense', accountId, 15_990n))).outcome).toBe('created')
  })

  it('deja rastro de quién autorizó el vínculo, y el historial no se puede reescribir', async () => {
    const { rows } = await recovered.admin.query(
      `select actor, detail from public.audit_events where owner_id = $1 and action = 'relink_owner'`,
      [ana],
    )
    expect(rows).toEqual([
      {
        actor: 'admin:saldo_migrator',
        detail: { reason: 'Recuperación ensayada', subject: 'auth-ana-nueva', previousSubject: 'auth-ana' },
      },
    ])
    await expect(recovered.admin.query('update private.identity_links set revoked_at = null')).rejects.toThrow(
      /revocar/,
    )
    await expect(recovered.admin.query('delete from private.identity_links')).rejects.toThrow(/inmutable/)
  })
})

it('borrar la identidad en Auth no toca el historial', async () => {
  // Auth no tiene ninguna relación con el dominio: el vínculo queda, pero ninguna sesión puede usarlo.
  const { rows } = await lost.admin.query(`select count(*)::int as links from pg_constraint
    where contype = 'f' and confrelid::regclass::text like 'auth.%'`)
  expect(rows[0].links).toBe(0)
})

it('avisa si una tabla nueva queda fuera del respaldo', async () => {
  await lost.admin.query('create table public.nueva (id int)')
  await expect(exportData(lost.admin, schemaVersion())).rejects.toThrow(/public\.nueva/)
})
