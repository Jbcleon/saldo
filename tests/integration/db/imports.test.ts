import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  type AccountId,
  type EntryId,
  ImportBasisSchema,
  type ImportedRecord,
  ImportRecordDetailSchema,
  money,
  type ReceiveImportRequest,
  ReceiveImportRequestSchema,
  type RecordOperation,
  recordReference,
} from '@/contracts'
import {
  clpSingle,
  createCategory,
  createDatabase,
  manual,
  openAccount,
  post,
  prepare,
  type TestDatabase,
  transfer,
  unwrap,
  user,
} from './harness'

let db: TestDatabase
let ledger: ReturnType<TestDatabase['ledger']>
let subject: string
let owner: string
let bank: AccountId
let card: AccountId
beforeAll(async () => {
  db = await createDatabase()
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

const clp = (minor: bigint) => money('CLP', minor)
const code = (value: string) => ({ ok: false, error: { code: value } })
const FILE = { channel: 'file' as const, provider: 'banco-ejemplo' }
const MAIL = { channel: 'email' as const, provider: 'correo-ejemplo' }
const BANK_REF = { ref: '1234', unit: 'CLP' as const, products: ['checking' as const] }

const movement = (key: string, changes: object = {}) => ({
  key,
  content: {
    type: 'movement' as const,
    movement: {
      ...{ externalId: null, occurredOn: '2026-01-15', postedOn: '2026-01-16', direction: 'out' as const },
      ...{ amount: clp(1_000n), original: null, description: 'Comercio sintético', nature: 'purchase' as const },
      ...{ installment: null, locator: 'fila 1', ...changes },
    },
  },
})
const statement = (key: string, total = 5_000n) => ({
  key,
  content: {
    type: 'statement' as const,
    statement: { closingOn: '2026-01-20', dueOn: '2026-02-05', total: clp(total), minimum: null },
  },
})
type Records = (ReturnType<typeof movement> | ReturnType<typeof statement>)[]
const documentOf = (records: Records, changes: object = {}, section: object = {}): ReceiveImportRequest =>
  ReceiveImportRequestSchema.parse({
    ...{ connection: FILE, institutionId: 'banco-ejemplo', sourceId: 'banco-ejemplo.cartola', adapterVersion: 1 },
    document: { key: randomUUID(), name: 'cartola-sintetica.xlsx', issuedOn: null },
    sections: [{ account: BANK_REF, accountId: bank, records, ...section }],
    ...{ notices: [], ...changes },
  })
const receive = async (records: Records, changes: object = {}, section: object = {}) =>
  unwrap(await ledger.imports.receive(documentOf(records, changes, section)))
const basis = async () => unwrap(await ledger.imports.basis())
const detail = async (id: string) => unwrap(await ledger.imports.record(id))
const pendingIn = async (id: string) => (await basis()).pending.filter(({ batchId }) => batchId === id)
/** Recibe un documento y entrega sus registros pendientes, en orden. */
const pendingOf = async (records: Records, changes: object = {}, section: object = {}) => {
  const { batchId } = await receive(records, changes, section)
  return (await pendingIn(batchId)) as [ImportedRecord, ...ImportedRecord[]]
}
/** La operación con la clave que le corresponde al registro, como la arma la aplicación. */
const keyed = async (recordId: string, operation: RecordOperation): Promise<RecordOperation> => {
  const { connection, attempt } = await detail(recordId)
  const idempotency = { source: connection.channel, connectionId: connection.id }
  return { ...operation, idempotency: { ...idempotency, reference: recordReference(recordId, attempt) } }
}
const confirm = async (recordId: string, operation = clpSingle('expense', bank, 1_000n)) =>
  post(ledger, await keyed(recordId, operation))
const reverse = async (entryId: EntryId) =>
  unwrap(await ledger.reverse({ idempotency: manual(), entryId, reversedOn: '2026-02-01', reason: 'Error' }))
const link = (recordId: string, entryId: EntryId) => ledger.imports.resolve({ action: 'link', recordId, entryId })
const raw = async (name: string, request: object) => (await db.rpc(user(subject)).rpc(name, { request })).error?.message

describe('recibir', () => {
  it('guarda el documento completo con la cuenta indicada, y repetirlo no escribe nada', async () => {
    const request = documentOf([movement('a'), statement('b')], {
      notices: [{ code: 'totals_missing', locator: null }],
    })
    const first = unwrap(await ledger.imports.receive(request))
    expect(first).toMatchObject({ outcome: 'created', added: 2, known: 0 })
    // Aunque el contenido llegue distinto, esas filas ya se recibieron.
    const [section] = request.sections
    const records = [movement('a', { description: 'Otro texto' })]
    const changed = { ...request, sections: [{ ...section, records }] } as ReceiveImportRequest
    expect(unwrap(await ledger.imports.receive(changed))).toEqual({ ...first, outcome: 'replayed' })

    const { batches, pending, pendingCount, connections, links } = await basis()
    expect(batches).toMatchObject([
      {
        ...{ id: first.batchId, connectionId: first.connectionId, notices: request.notices },
        records: { pending: 2, confirmed: 0, linked: 0, dismissed: 0 },
      },
    ])
    expect(pendingCount).toBe(2)
    expect(pending).toMatchObject([
      { accountId: bank, account: BANK_REF, state: 'pending', entryId: null, content: movement('a').content },
      { accountId: bank, content: statement('b').content },
    ])
    expect(connections).toEqual([
      { id: first.connectionId, ...FILE, lastSyncedAt: null, attempt: null, gaps: [], skipped: null },
    ])
    expect(links).toEqual([{ institutionId: 'banco-ejemplo', ref: '1234', unit: 'CLP', accountId: bank }])
  })

  it('una sección que se dejó fuera se puede importar después, sin tocar lo recibido', async () => {
    const request = documentOf([movement('a')])
    const first = unwrap(await ledger.imports.receive(request))
    const account = { ref: '9876', unit: 'CLP', products: ['credit_card'] }
    const rest = documentOf([movement('b')], { document: request.document }, { account, accountId: card })
    const both = { ...request, sections: [...request.sections, ...rest.sections] }
    const second = unwrap(await ledger.imports.receive(both))
    expect(second).toMatchObject({ outcome: 'created', added: 1, known: 1 })
    expect(second.batchId).not.toBe(first.batchId)
    expect(unwrap(await ledger.imports.receive(both))).toMatchObject({ outcome: 'replayed', batchId: first.batchId })
    const { pending } = await basis()
    expect(pending.map(({ accountId }) => accountId)).toEqual([bank, card])
  })

  it('reenviar una sección recibida con otra cuenta no la repite ni cambia su vínculo', async () => {
    const request = documentOf([movement('cuenta-1:a')])
    const first = unwrap(await ledger.imports.receive(request))
    const second = await openAccount(ledger, 'checking', 'CLP')
    // La clave incluye la cuenta: con otra, el mismo hecho trae otra clave.
    const moved = documentOf([movement('cuenta-2:a')], { document: request.document }, { accountId: second })
    expect(unwrap(await ledger.imports.receive(moved))).toEqual({ ...first, outcome: 'replayed' })
    const nameless = { account: { ...BANK_REF, ref: null } }
    const rest = documentOf([movement('b')], { document: request.document }, nameless)
    const both = { ...request, sections: [...moved.sections, ...rest.sections] }
    expect(unwrap(await ledger.imports.receive(both))).toMatchObject({ outcome: 'created', added: 1, known: 1 })
    expect(unwrap(await ledger.imports.receive(both))).toEqual({ ...first, outcome: 'replayed' })
    const { links, pendingCount } = await basis()
    expect(links).toMatchObject([{ accountId: bank }])
    expect(pendingCount).toBe(2)
    // Otra versión del lector sí vuelve a leerlo.
    expect(unwrap(await ledger.imports.receive({ ...moved, adapterVersion: 2 }))).toMatchObject({ added: 1 })
  })

  it('reconoce un registro por su clave en otro documento, también si se descartó', async () => {
    const [record] = await pendingOf([movement('a')])
    unwrap(await ledger.imports.resolve({ action: 'dismiss', recordId: record.id, note: 'No es mío' }))
    expect(await receive([movement('a', { description: 'Otro texto' }), movement('b')])).toMatchObject({
      ...{ outcome: 'created', added: 1, known: 1 },
    })
    expect((await detail(record.id)).record).toMatchObject({ state: 'dismissed', content: movement('a').content })
    // Otra versión del lector vuelve a leer el mismo documento: lo conocido se reconoce.
    const request = documentOf([movement('a'), movement('b')])
    expect(unwrap(await ledger.imports.receive(request))).toMatchObject({ added: 0, known: 2 })
    expect(unwrap(await ledger.imports.receive({ ...request, adapterVersion: 2 }))).toMatchObject({
      ...{ outcome: 'created', added: 0, known: 2 },
    })
    // La misma clave en otra conexión es otro registro: puede ser el aviso del mismo hecho.
    expect(await receive([movement('a')], { connection: MAIL })).toMatchObject({ added: 1, known: 0 })
  })

  it('el mismo documento recibido a la vez entra una sola vez', async () => {
    const request = documentOf([movement('a'), movement('b')])
    const clients = await Promise.all(Array.from({ length: 6 }, () => db.connect()))
    const results = await Promise.all(
      clients.map(async (client) => unwrap(await db.ledger(user(subject), client).imports.receive(request))),
    )
    expect(results.map(({ outcome }) => outcome).sort()).toEqual(['created', ...Array(5).fill('replayed')])
    expect(new Set(results.map(({ batchId }) => batchId)).size).toBe(1)
    expect((await basis()).pendingCount).toBe(2)
  })

  it('usa el vínculo guardado solo si el producto corresponde, y deja sin cuenta lo demás', async () => {
    await receive([movement('a')])
    const unknown = { accountId: null }
    const [known] = await pendingOf([movement('b')], {}, unknown)
    expect(known.accountId).toBe(bank)
    const cardWithSameDigits = { ...unknown, account: { ...BANK_REF, products: ['credit_card'] } }
    const [other] = await pendingOf([movement('c')], {}, cardWithSameDigits)
    expect(other.accountId).toBeNull()
    const [unnamed] = await pendingOf([movement('d')], {}, { ...unknown, account: { ...BANK_REF, ref: null } })
    expect(unnamed.accountId).toBeNull()
  })

  it('una cuenta cerrada falla si se indica, y no detiene lo que llega por un vínculo', async () => {
    await receive([movement('a')])
    unwrap(await ledger.closeAccount({ idempotency: manual(), accountId: bank, closedOn: '2026-02-01' }))
    expect(await ledger.imports.receive(documentOf([movement('b')]))).toEqual(code('account_closed'))
    const [record] = await pendingOf([movement('b')], {}, { accountId: null })
    expect(record.accountId).toBe(bank)
  })

  it('rechaza el documento entero si algo no corresponde, sin dejar rastro', async () => {
    const dollars = await openAccount(ledger, 'checking', 'USD')
    const cases: [object, string][] = [
      [{ accountId: randomUUID() }, 'not_found'],
      [{ accountId: dollars }, 'unit_mismatch'],
      [{ accountId: card }, 'invalid_input'],
    ]
    for (const [section, expected] of cases) {
      expect(await ledger.imports.receive(documentOf([movement('a')], {}, section))).toMatchObject(code(expected))
    }
    // Lo que el contrato ya rechaza tampoco entra si alguien llama a la RPC directamente.
    const valid = JSON.parse(JSON.stringify(documentOf([movement('a')])))
    const withMovement = (changes: object) => ({
      ...valid,
      sections: [{ ...valid.sections[0], records: [movement('a', changes)] }],
    })
    for (const broken of [
      { ...valid, ownerId: owner },
      { ...valid, connection: { channel: 'manual', provider: 'x' } },
      { ...valid, connection: { channel: 'file', provider: 'Con Espacios' } },
      { ...valid, institutionId: 'Banco' },
      { ...valid, sourceId: 'sin-punto' },
      { ...valid, adapterVersion: 0 },
      { ...valid, sections: [] },
      { ...valid, notices: [{ code: 'otro', locator: null }] },
      { ...valid, sections: [{ ...valid.sections[0], records: [movement('a'), movement('a')] }] },
      { ...valid, sections: [{ ...valid.sections[0], account: { ...BANK_REF, products: ['nada'] }, accountId: null }] },
      withMovement({ amount: clp(0n) }),
      withMovement({ amount: clp(-1n) }),
      withMovement({ amount: money('USD', 1n) }),
      withMovement({ original: clp(1n) }),
      withMovement({ occurredOn: '2026-01-17' }),
      withMovement({ nature: 'orden' }),
      withMovement({ installment: { part: 'one', number: 4, count: 3, total: null } }),
      withMovement({ extra: true }),
    ]) {
      expect(await raw('receive_import', broken), JSON.stringify(broken)).toMatch(/^(invalid_input|unit_mismatch)$/)
    }
    expect(await basis()).toMatchObject({ batches: [], connections: [], links: [], pendingCount: 0 })
  })
})

describe('decidir', () => {
  it('confirmar crea el asiento una vez; repetirlo devuelve el mismo y el registro queda respaldándolo', async () => {
    const [record] = await pendingOf([movement('a')])
    const operation = await keyed(record.id, clpSingle('expense', bank, 1_000n))
    const { entryId } = unwrap(await post(ledger, operation))
    expect(await detail(record.id)).toMatchObject({ record: { state: 'confirmed', entryId }, attempt: 1 })
    expect(unwrap(await post(ledger, operation))).toEqual({ outcome: 'replayed', entryId })
    for (const request of [
      { action: 'link' as const, recordId: record.id, entryId },
      { action: 'assign' as const, recordId: record.id, accountId: bank },
      { action: 'dismiss' as const, recordId: record.id, note: null },
      { action: 'reopen' as const, recordId: record.id },
    ]) {
      expect(await ledger.imports.resolve(request)).toEqual(code('already_resolved'))
    }
    expect(unwrap(await ledger.entryDetail(entryId)).evidence).toMatchObject([
      {
        recordId: record.id,
        institutionId: 'banco-ejemplo',
        documentName: 'cartola-sintetica.xlsx',
        state: 'confirmed',
      },
    ])
  })

  it('después de revertir vuelve a pendiente y se puede confirmar otra vez, con otro intento', async () => {
    const [record] = await pendingOf([movement('a')])
    const spent = await keyed(record.id, clpSingle('expense', bank, 1_000n))
    const first = unwrap(await post(ledger, spent)).entryId
    await reverse(first)
    expect(await detail(record.id)).toMatchObject({ record: { state: 'pending', entryId: null }, attempt: 2 })
    // La clave gastada no responde con el asiento revertido.
    expect(await post(ledger, spent)).toMatchObject(code('already_resolved'))
    const second = unwrap(await confirm(record.id, clpSingle('expense', bank, 900n)))
    expect(second.outcome).toBe('created')
    expect(await detail(record.id)).toMatchObject({
      record: { state: 'confirmed', entryId: second.entryId },
      attempt: 2,
    })
    await reverse(second.entryId)
    expect((await detail(record.id)).attempt).toBe(3)
    unwrap(await ledger.imports.resolve({ action: 'dismiss', recordId: record.id, note: null }))
    expect(await confirm(record.id)).toMatchObject(code('already_resolved'))
    expect(unwrap(await ledger.entryDetail(first)).evidence).toEqual([])
  })

  it('vincular, repetir, reabrir y descartar; revertir el asiento vinculado lo deja pendiente', async () => {
    const [record] = await pendingOf([movement('a')])
    const existing = unwrap(await post(ledger, clpSingle('expense', bank, 1_000n))).entryId
    const other = unwrap(await post(ledger, clpSingle('expense', bank, 1_000n))).entryId
    expect(unwrap(await link(record.id, existing))).toMatchObject({ outcome: 'created', state: 'linked' })
    expect(unwrap(await link(record.id, existing))).toMatchObject({ outcome: 'replayed', state: 'linked' })
    expect(await link(record.id, other)).toEqual(code('already_resolved'))
    expect(await confirm(record.id)).toMatchObject(code('already_resolved'))
    const reopen = () => ledger.imports.resolve({ action: 'reopen', recordId: record.id })
    expect(unwrap(await reopen())).toMatchObject({ outcome: 'created', state: 'pending' })
    expect(unwrap(await reopen())).toMatchObject({ outcome: 'replayed', state: 'pending' })
    unwrap(await link(record.id, other))
    await reverse(other)
    expect((await detail(record.id)).record).toMatchObject({ state: 'pending', entryId: null })
    expect(await link(record.id, other)).toEqual(code('already_reversed'))
    const dismiss = () => ledger.imports.resolve({ action: 'dismiss', recordId: record.id, note: 'Repetido' })
    expect(unwrap(await dismiss())).toMatchObject({ outcome: 'created', state: 'dismissed' })
    expect(unwrap(await dismiss())).toMatchObject({ outcome: 'replayed', state: 'dismissed' })
    unwrap(await reopen())
    expect(unwrap(await confirm(record.id)).outcome).toBe('created')
  })

  it('solo se vincula con un asiento vigente que mueva su cuenta', async () => {
    const [record, bill] = await pendingOf([movement('a'), statement('b')])
    const spent = unwrap(await post(ledger, clpSingle('expense', card, 1_000n))).entryId
    expect(await link(record.id, spent)).toMatchObject(code('invalid_input'))
    expect(await link(record.id, randomUUID() as EntryId)).toMatchObject(code('not_found'))
    expect(await link(randomUUID(), spent)).toMatchObject(code('not_found'))
    const own = unwrap(await post(ledger, clpSingle('expense', bank, 1_000n))).entryId
    // Un estado de cuenta no es un movimiento.
    expect(await link(bill?.id ?? '', own)).toMatchObject(code('invalid_input'))
    const { entryId: reversal } = await reverse(own)
    expect(await link(record.id, reversal)).toMatchObject(code('invalid_input'))
  })

  it('otra lectura del mismo documento sigue siendo el mismo documento', async () => {
    const request = documentOf([movement('a')])
    const [first] = await pendingIn(unwrap(await ledger.imports.receive(request)).batchId)
    const again = { ...documentOf([movement('b')], { document: request.document }), adapterVersion: 2 }
    const [late] = await pendingIn(unwrap(await ledger.imports.receive(again)).batchId)
    const { entryId } = unwrap(await confirm(first?.id ?? ''))
    expect(await link(late?.id ?? '', entryId)).toMatchObject(code('already_resolved'))
  })

  it('dos filas del mismo documento no respaldan el mismo asiento; las de otro documento sí', async () => {
    const [first, second] = await pendingOf([movement('a'), movement('b')])
    const { entryId } = unwrap(await confirm(first.id))
    expect(await link(second?.id ?? '', entryId)).toMatchObject(code('already_resolved'))
    const [notice] = await pendingOf([movement('c')], { connection: MAIL })
    unwrap(await link(notice.id, entryId))
    const { evidence } = unwrap(await ledger.entryDetail(entryId))
    expect(evidence.map(({ recordId, state }) => [recordId, state])).toEqual([
      [first.id, 'confirmed'],
      [notice.id, 'linked'],
    ])
  })

  it('confirmar y vincular a la vez deja un solo hecho', async () => {
    const [one, two] = await Promise.all([db.connect(), db.connect()])
    for (let round = 0; round < 12; round++) {
      const [record] = await pendingOf([movement(`r${round}`)])
      const existing = unwrap(await post(ledger, clpSingle('expense', bank, 1_000n))).entryId
      const operation = await keyed(record.id, clpSingle('expense', bank, 1_000n))
      const results = await Promise.all([
        post(db.ledger(user(subject), one), operation),
        db.ledger(user(subject), two).imports.resolve({ action: 'link', recordId: record.id, entryId: existing }),
      ])
      expect(results.filter((result) => result.ok)).toHaveLength(1)
      const failed = results.find((result) => !result.ok)
      expect(failed).toMatchObject(code('already_resolved'))
    }
  })

  it('lo que nace de un registro es de su conexión, de su cuenta y de su tipo', async () => {
    const [record, bill] = await pendingOf([movement('a'), statement('b')])
    expect(await confirm(record.id, clpSingle('expense', card, 1_000n))).toMatchObject(code('invalid_input'))
    const billed = await keyed(bill?.id ?? '', clpSingle('expense', bank, 1_000n))
    expect(await post(ledger, billed)).toMatchObject(code('invalid_input'))
    const operation = await keyed(record.id, clpSingle('expense', bank, 1_000n))
    const { connectionId } = await receive([], { connection: MAIL })
    const elsewhere = { ...operation.idempotency, source: 'email' as const, connectionId }
    expect(await post(ledger, { ...operation, idempotency: elsewhere })).toMatchObject(code('already_resolved'))
    const ahead = { ...operation.idempotency, reference: recordReference(record.id, 2) }
    expect(await post(ledger, { ...operation, idempotency: ahead })).toMatchObject(code('already_resolved'))
    const invented = { ...operation.idempotency, reference: recordReference(randomUUID()) }
    expect(await post(ledger, { ...operation, idempotency: invented })).toMatchObject(code('already_resolved'))
    // Un traspaso toca la cuenta por cualquiera de sus dos lados.
    const paid = transfer('debt_payment', [bank, clp(1_000n)], [card, clp(1_000n)])
    expect(unwrap(await confirm(record.id, paid)).outcome).toBe('created')
  })

  it('desde la cola de revisión: espera, se descarta y gasta su intento, o se confirma', async () => {
    const [record] = await pendingOf([movement('a')])
    const queue = async () => {
      const operation = await keyed(record.id, clpSingle('expense', bank, 1_000n))
      return { operation, ...unwrap(await ledger.enqueue({ operation, reason: 'fx_missing' })) }
    }
    const first = await queue()
    expect(await detail(record.id)).toMatchObject({
      record: { state: 'pending', reviewId: first.reviewId },
      attempt: 1,
    })
    unwrap(await ledger.resolve({ action: 'dismiss', reviewId: first.reviewId, note: null }))
    expect(await detail(record.id)).toMatchObject({ record: { state: 'pending', reviewId: null }, attempt: 2 })
    const second = await queue()
    expect(second.reviewId).not.toBe(first.reviewId)
    const { entryId } = unwrap(await post(ledger, second.operation))
    expect(await detail(record.id)).toMatchObject({
      record: { state: 'confirmed', entryId, reviewId: null },
      attempt: 2,
    })
    const wrong = await keyed((await pendingOf([movement('b')]))[0].id, clpSingle('expense', card, 1_000n))
    expect(await ledger.enqueue({ operation: wrong, reason: 'fx_missing' })).toMatchObject(code('invalid_input'))
  })

  it('nada anterior a la apertura entra desde un documento, tampoco editado en la cola de revisión', async () => {
    const opened = { name: 'Nueva', institution: null, productKind: 'savings' as const, unit: 'CLP' as const }
    const { accountId: later } = unwrap(
      await ledger.openAccount({
        ...{ idempotency: manual(), account: { ...opened, openedOn: '2026-01-17' }, opening: null, openingKnown: true },
      }),
    )
    const [record] = await pendingOf([movement('a')])
    const spend = clpSingle('expense', bank, 1_000n)
    const on = (date: string, operation: RecordOperation = spend) => ({
      ...operation,
      occurredOn: date,
      postedOn: date,
    })
    const early = { ok: false, error: { code: 'invalid_input' } }
    expect(await confirm(record.id, on('2025-12-31'))).toMatchObject(early)
    // La cuenta del otro lado también cuenta: abrió un día después.
    const moved = transfer('own_transfer', [bank, clp(1_000n)], [later, clp(1_000n)])
    expect(await confirm(record.id, on('2026-01-16', moved))).toMatchObject(early)
    expect(await ledger.enqueue({ operation: await keyed(record.id, on('2025-12-31')), reason: 'x' })).toMatchObject(
      early,
    )
    const operation = await keyed(record.id, spend)
    const { reviewId } = unwrap(await ledger.enqueue({ operation, reason: 'fx_missing' }))
    const resolve = async (edited: RecordOperation) =>
      ledger.resolve({ action: 'confirm', reviewId, entry: unwrap(await prepare(ledger, edited)) })
    expect(await resolve({ ...operation, occurredOn: '2025-12-31', postedOn: '2025-12-31' })).toMatchObject(early)
    expect((await detail(record.id)).record.state).toBe('pending')
    expect(unwrap(await resolve(operation)).outcome).toBe('created')
    // Lo escrito a mano conserva su regla.
    expect(unwrap(await post(ledger, on('2025-12-31'))).outcome).toBe('created')
  })

  it('un estado de cuenta confirmado queda en su tarjeta', async () => {
    const account = { ref: '9876', unit: 'CLP', products: ['credit_card'] }
    const [record] = await pendingOf([statement('a')], {}, { account, accountId: card })
    const { connection } = await detail(record.id)
    const key = { source: connection.channel, connectionId: connection.id, reference: recordReference(record.id) }
    const { content } = statement('a')
    const save = (accountId: AccountId) =>
      ledger.cards.recordStatement({ idempotency: key, accountId, ...content.statement })
    const another = await openAccount(ledger, 'credit_card', 'CLP')
    expect(await save(another)).toMatchObject(code('invalid_input'))
    expect(unwrap(await save(card)).outcome).toBe('created')
    expect(unwrap(await save(card)).outcome).toBe('replayed')
    expect(await detail(record.id)).toMatchObject({ record: { state: 'confirmed', entryId: null }, attempt: 1 })
  })

  it('asignar cuenta: la valida y conserva la última', async () => {
    const [record] = await pendingOf([movement('a')], {}, { accountId: null })
    const assign = (accountId: AccountId) =>
      ledger.imports.resolve({ action: 'assign', recordId: record.id, accountId })
    expect(await confirm(record.id)).toMatchObject(code('invalid_input'))
    expect(await assign(randomUUID() as AccountId)).toMatchObject(code('not_found'))
    expect(await assign(await openAccount(ledger, 'checking', 'USD'))).toMatchObject(code('unit_mismatch'))
    expect(await assign(card)).toMatchObject(code('invalid_input'))
    expect(unwrap(await assign(bank))).toMatchObject({ outcome: 'created', state: 'pending' })
    expect(unwrap(await assign(bank)).outcome).toBe('replayed')
    const second = await openAccount(ledger, 'checking', 'CLP')
    unwrap(await assign(second))
    expect((await detail(record.id)).record.accountId).toBe(second)
  })
})

describe('cuentas de origen y reglas', () => {
  it('vincular completa los pendientes sin cuenta de esa identificación y rige para lo que llegue', async () => {
    const unknown = { accountId: null }
    const [first] = await pendingOf([movement('a')], {}, unknown)
    const [otherRef] = await pendingOf([movement('b')], {}, { ...unknown, account: { ...BANK_REF, ref: '5678' } })
    const cardLike = { ...unknown, account: { ...BANK_REF, products: ['credit_card'] } }
    const [otherProduct] = await pendingOf([movement('c')], {}, cardLike)
    const request = { institutionId: 'banco-ejemplo', ref: '1234', unit: 'CLP', accountId: bank } as Parameters<
      typeof ledger.imports.linkAccount
    >[0]
    expect(unwrap(await ledger.imports.linkAccount(request))).toEqual({ accountId: bank, updated: 1 })
    expect(unwrap(await ledger.imports.linkAccount(request))).toEqual({ accountId: bank, updated: 0 })
    expect((await detail(first.id)).record.accountId).toBe(bank)
    expect((await detail(otherRef.id)).record.accountId).toBeNull()
    expect((await detail(otherProduct.id)).record.accountId).toBeNull()
    const second = await openAccount(ledger, 'checking', 'CLP')
    unwrap(await ledger.imports.linkAccount({ ...request, accountId: second }))
    expect((await basis()).links).toEqual([{ ...request, accountId: second }])
    expect((await pendingOf([movement('d')], {}, unknown))[0].accountId).toBe(second)
    // Cambiar el vínculo no mueve lo que ya tenía cuenta.
    expect((await detail(first.id)).record.accountId).toBe(bank)
    expect(await ledger.imports.linkAccount({ ...request, unit: 'USD' })).toMatchObject(code('unit_mismatch'))
  })

  it('una regla se crea, se reemplaza y se apaga, también si su categoría se archivó', async () => {
    const categoryId = await createCategory(ledger, 'Comida')
    const save = (changes: object, idempotency = manual()) =>
      ledger.imports.saveRule({
        ...{ idempotency, ruleId: null, contains: 'ALMACÉN', direction: null, institutionId: null, accountId: null },
        ...{ categoryId, enabled: true, ...changes },
      })
    const idempotency = manual()
    const { ruleId } = unwrap(await save({}, idempotency))
    expect(unwrap(await save({}, idempotency))).toEqual({ outcome: 'replayed', ruleId })
    expect(await save({ contains: 'otra' }, idempotency)).toEqual(code('idempotency_conflict'))
    unwrap(await save({ ruleId, contains: 'Mercado', direction: 'out', accountId: bank }))
    const current = {
      id: ruleId,
      contains: 'Mercado',
      direction: 'out',
      institutionId: null,
      accountId: bank,
      categoryId,
    }
    expect((await basis()).rules).toEqual([{ ...current, enabled: true }])
    unwrap(await ledger.categories.archive({ categoryId, archived: true }))
    expect((await basis()).rules).toEqual([{ ...current, enabled: false }])
    expect(await save({ ruleId })).toMatchObject(code('invalid_input'))
    expect(unwrap(await save({ ruleId, enabled: false })).outcome).toBe('created')
    expect(await save({ ruleId: randomUUID() })).toMatchObject(code('not_found'))
    expect(await save({ categoryId: randomUUID(), enabled: false })).toMatchObject(code('not_found'))
  })
})

describe('sincronizar', () => {
  const start = () => ledger.imports.startSync({ connection: MAIL })
  const completed = (syncId: string, cursor: string, gap: { from: string; to: string } | null = null) =>
    ledger.imports.finishSync({ result: 'completed', syncId, cursor, gap, ignored: 3, unreadable: 1 })
  const expire = async (syncId: string) => {
    // Solo la prueba puede mover el reloj: la tabla no admite cambios.
    await db.admin.query('alter table public.sync_runs disable trigger user')
    await db.admin.query(`update public.sync_runs set started_at = started_at - interval '6 minutes' where id = $1`, [
      syncId,
    ])
    await db.admin.query('alter table public.sync_runs enable trigger user')
  }

  it('un turno a la vez, y solo al completar avanza el punto', async () => {
    const first = unwrap(await start())
    expect(first).toMatchObject({ cursor: null, lastSyncedAt: null })
    expect(await start()).toEqual(code('sync_in_progress'))
    expect((await basis()).connections).toMatchObject([{ ...MAIL, attempt: { state: 'running' }, lastSyncedAt: null }])
    unwrap(await ledger.imports.finishSync({ result: 'failed', syncId: first.syncId, reason: 'unauthorized' }))
    expect((await basis()).connections).toMatchObject([{ attempt: { state: 'unauthorized' }, lastSyncedAt: null }])
    const second = unwrap(await start())
    expect(second.cursor).toBeNull()
    const gap = { from: '2026-01-01', to: '2026-01-03' }
    expect(unwrap(await completed(second.syncId, 'p-1', gap)).outcome).toBe('created')
    expect(unwrap(await completed(second.syncId, 'p-1', gap)).outcome).toBe('replayed')
    expect(await completed(second.syncId, 'p-2', gap)).toEqual(code('idempotency_conflict'))
    expect((await basis()).connections).toMatchObject([
      { attempt: null, gaps: [gap], skipped: { ignored: 3, unreadable: 1 }, lastSyncedAt: expect.any(String) },
    ])
    const third = unwrap(await start())
    expect(third).toMatchObject({ cursor: 'p-1', lastSyncedAt: expect.any(String) })
    unwrap(await ledger.imports.finishSync({ result: 'failed', syncId: third.syncId, reason: 'unavailable' }))
    expect(unwrap(await start()).cursor).toBe('p-1')
  })

  it('conserva un punto opaco largo y rechaza exceder el límite también por RPC directa', async () => {
    const first = unwrap(await start())
    const cursor = 'x'.repeat(8192)
    unwrap(await completed(first.syncId, cursor))
    const next = unwrap(await start())
    expect(next.cursor).toBe(cursor)
    expect(
      await raw('finish_sync', {
        result: 'completed',
        syncId: next.syncId,
        cursor: 'x'.repeat(8193),
        gap: null,
        ignored: 0,
        unreadable: 0,
      }),
    ).toContain('sync_results_cursor_check')
    // El rechazo no consume el turno ni altera el último punto.
    unwrap(await completed(next.syncId, cursor))
    expect(unwrap(await start()).cursor).toBe(cursor)
  })

  it('uno vencido se informa, puede terminar, y si otro lo tomó ya no escribe', async () => {
    const first = unwrap(await start())
    await expire(first.syncId)
    expect((await basis()).connections).toMatchObject([{ attempt: { state: 'unavailable' } }])
    unwrap(await completed(first.syncId, 'p-1'))
    const second = unwrap(await start())
    await expire(second.syncId)
    const third = unwrap(await start())
    expect(third.cursor).toBe('p-1')
    expect(await completed(second.syncId, 'p-2')).toEqual(code('stale_position'))
    unwrap(await completed(third.syncId, 'p-3'))
    expect(unwrap(await start()).cursor).toBe('p-3')
  })

  it('dos que empiezan a la vez: uno espera su turno', async () => {
    const clients = await Promise.all(Array.from({ length: 6 }, () => db.connect()))
    const results = await Promise.all(
      clients.map((client) => db.ledger(user(subject), client).imports.startSync({ connection: MAIL })),
    )
    expect(results.filter(({ ok }) => ok)).toHaveLength(1)
    expect(results.filter(({ ok }) => !ok)).toEqual(Array(5).fill(code('sync_in_progress')))
  })
})

describe('lecturas', () => {
  it('la revisión trae los asientos cercanos de las cuentas con pendientes y lo que ya los respalda', async () => {
    const spend = async (on: string, accountId = bank) =>
      unwrap(await post(ledger, { ...clpSingle('expense', accountId, 1_000n), occurredOn: on, postedOn: on })).entryId
    const near = await spend('2026-01-06')
    await spend('2026-01-04')
    const last = await spend('2026-01-26')
    await spend('2026-01-27')
    await spend('2026-01-15', card)
    const undone = await spend('2026-01-15')
    await reverse(undone)
    const [first] = await pendingOf([movement('a'), movement('b')])
    unwrap(await link(first.id, near))
    const { entries, accounts, pending, pendingCount, batches } = await basis()
    expect(ImportBasisSchema.parse(await basis()).entries).toHaveLength(2)
    expect(entries).toMatchObject([
      {
        ...{ entryId: near, kind: 'expense', installments: null },
        ...{ legs: [{ accountId: bank, amount: clp(-1_000n) }] },
        evidence: [{ batchId: first.batchId, sourceId: 'banco-ejemplo.cartola', accountId: bank }],
      },
      { entryId: last, evidence: [] },
    ])
    expect(accounts.map(({ accountId }) => accountId)).toEqual([bank, card])
    expect([pending.length, pendingCount]).toEqual([1, 1])
    expect(batches[0]?.records).toEqual({ pending: 1, confirmed: 0, linked: 1, dismissed: 0 })
  })

  it('una compra en cuotas se considera aunque sea antigua', async () => {
    const bought = unwrap(await post(ledger, clpSingle('expense', card, 90_000n))).entryId
    const plan = { count: 3, interest: 'none' as const, firstClosingOn: '2026-01-20' }
    unwrap(await ledger.cards.setInstallmentPlan({ idempotency: manual(), entryId: bought, ...plan }))
    const account = { ref: '9876', unit: 'CLP', products: ['credit_card'] }
    const late = movement('a', { occurredOn: '2026-04-15', postedOn: '2026-04-16' })
    await receive([late], {}, { account, accountId: card })
    expect((await basis()).entries).toMatchObject([{ entryId: bought, installments: 3 }])
  })

  it('cada movimiento dice de dónde salió', async () => {
    const all = { accountId: null, status: null, from: null, to: null, search: null, cursor: null, limit: 100 }
    const origins = async () =>
      new Map(unwrap(await ledger.movements(all)).items.map(({ entryId, origin }) => [entryId, origin]))
    const written = unwrap(await post(ledger, clpSingle('expense', bank, 5n))).entryId
    const [first, second] = await pendingOf([movement('a'), movement('b')])
    const born = unwrap(await confirm(first.id)).entryId
    expect(await origins()).toEqual(
      new Map([
        [written, 'manual'],
        [born, 'imported'],
      ]),
    )
    unwrap(await link(second?.id ?? '', written))
    const [notice] = await pendingOf([movement('c')], { connection: MAIL })
    unwrap(await link(notice.id, born))
    expect(await origins()).toEqual(
      new Map([
        [written, 'reconciled'],
        [born, 'reconciled'],
      ]),
    )
    unwrap(await ledger.imports.resolve({ action: 'reopen', recordId: notice.id }))
    expect((await origins()).get(born)).toBe('imported')
    // Al revertirlo, sigue habiendo nacido de un documento.
    const { entryId: reversal } = await reverse(born)
    expect((await origins()).get(born)).toBe('imported')
    expect((await origins()).get(reversal)).toBe('manual')
  })

  it('lo ajeno no existe', async () => {
    const [record] = await pendingOf([movement('a')])
    const { syncId } = unwrap(await ledger.imports.startSync({ connection: MAIL }))
    const categoryId = await createCategory(ledger, 'Comida')
    const mine = unwrap(await post(ledger, clpSingle('expense', bank, 5n))).entryId
    const other = randomUUID()
    await db.provision(other)
    const { imports, ...foreign } = db.ledger(user(other))
    const own = await openAccount(foreign as typeof ledger, 'checking', 'CLP')
    expect(await imports.record(record.id)).toEqual(code('not_found'))
    expect(await imports.receive(documentOf([movement('a')]))).toMatchObject(code('not_found'))
    for (const action of [
      { action: 'link' as const, entryId: mine },
      { action: 'assign' as const, accountId: own },
      { action: 'dismiss' as const, note: null },
      { action: 'reopen' as const },
    ]) {
      expect(await imports.resolve({ recordId: record.id, ...action })).toMatchObject(code('not_found'))
    }
    expect(await imports.finishSync({ result: 'failed', syncId, reason: 'rejected' })).toMatchObject(code('not_found'))
    const rule = {
      ...{ idempotency: manual(), ruleId: null, contains: 'abc', direction: null, institutionId: null },
      ...{ accountId: null, categoryId, enabled: true },
    }
    expect(await imports.saveRule(rule)).toMatchObject(code('not_found'))
    const operation = await keyed(record.id, clpSingle('expense', own, 1_000n))
    expect(await post(foreign as typeof ledger, operation)).toMatchObject(code('already_resolved'))
    expect(unwrap(await imports.basis())).toMatchObject({
      ...{ connections: [], batches: [], pending: [], pendingCount: 0, entries: [], links: [], rules: [] },
    })
    // La misma conexión y el mismo documento de dos personas no se mezclan.
    const request = documentOf([movement('a')], {}, { accountId: own })
    expect(unwrap(await imports.receive(request))).toMatchObject({ added: 1, known: 0 })
    expect(ImportRecordDetailSchema.parse(await detail(record.id)).record.state).toBe('pending')
  })
})
