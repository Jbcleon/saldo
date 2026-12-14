import { describe, expect, it, vi } from 'vitest'
import { importDocument } from '@/application/ingestion/documents'
import { type ConfirmRecord, confirmRecord, confirmStatement, linkRecord } from '@/application/ingestion/review'
import { fail, ok, recordReference } from '@/contracts'
import { CATALOG } from '@/infrastructure/ingestion/catalog'
import { accountRows, cardPdf, workbook } from '../../../scripts/ingestion/documents'
import { type AccountKey, expectOk, idOf } from '../domain/support'
import { accountOf, clp, MemoryStore, now, planningOf, uuid } from './support'

// Cada documento se lee en un hilo nuevo, que tarda en partir si el equipo está ocupado.
vi.setConfig({ testTimeout: 30_000 })

const movements = [
  { on: '2026-01-05', description: 'PAGO TARJETA DE CREDITO', amount: -80_000 },
  { on: '2026-01-06', description: 'Compra Comercio Ficticio', amount: -10_000 },
]
const charges = [
  { on: '2026-01-05', description: 'Pago cancelado', amount: -80_000 },
  {
    ...{ on: '2026-01-08', description: 'Tienda Inventada', amount: 20_000 },
    installment: { number: 1, count: 3, price: 60_000 },
  },
]

async function setup(account: Parameters<typeof accountOf>[1] = {}) {
  const store = new MemoryStore([accountOf('bank', account), accountOf('card'), accountOf('savings')])
  const load = async (bytes: Uint8Array, key: AccountKey) =>
    expectOk(
      await importDocument(
        { name: 'a', bytes, institutionId: null, accounts: [idOf(key)] },
        { ...CATALOG, imports: store.imports },
      ),
    )
  const statement = { issuedOn: '2026-01-10', account: '0012340099', opening: 500_000, movements }
  await load(workbook({ a: accountRows(statement) }, 'xls'), 'bank')
  const card = { closingOn: '2026-01-20', dueOn: '2026-02-05', card: '4321', pending: 80_000, minimum: 1_000 }
  await load(cardPdf({ ...card, charges }), 'card')
  const [payment, purchase, received, quota, billed] = store.records.map(({ id }) => id) as [
    ...[string, string, string, string, string],
  ]
  const recordStatement = vi.fn(async (_: unknown) => ok({ outcome: 'created' as const, statementId: uuid(1) }))
  const setInstallmentPlan = vi.fn(async ({ entryId }) => ok({ outcome: 'created' as const, entryId }))
  const resolveOccurrence = vi.fn(async (_: unknown) => ok({ outcome: 'created' as const, recurrenceId: uuid(50) }))
  const ports = {
    ...store,
    cards: { recordStatement, setInstallmentPlan },
    planning: { basis: async () => ok(planningOf()), resolveOccurrence },
  } as unknown as Parameters<typeof confirmRecord>[1]
  const confirm = (recordId: string, operation: object, extra: Partial<ConfirmRecord> = {}) =>
    confirmRecord(
      {
        ...{ recordId, splits: [], installments: null, obligation: null, also: [] },
        operation: {
          ...{ occurredOn: '2026-01-06', postedOn: '2026-01-06', description: 'Comercio', fxQuotes: [] },
          ...operation,
        } as unknown as ConfirmRecord['operation'],
        ...extra,
      },
      ports,
      now,
    )
  return {
    ...{ store, ports, confirm, recordStatement, setInstallmentPlan, resolveOccurrence },
    ids: { payment, purchase, received, quota, billed },
  }
}
const expense = { type: 'expense', accountId: idOf('bank'), amount: clp(10_000) }

describe('confirmar un movimiento importado', () => {
  it('registra un solo asiento con la procedencia en su clave, y repetirlo no duplica', async () => {
    const { store, confirm, ids } = await setup()
    for (let i = 0; i < 2; i++) expect(expectOk(await confirm(ids.purchase, expense)).state).toBe('posted')
    expect(store.entries.map(({ idempotency }) => idempotency)).toEqual([
      { source: 'file', connectionId: store.connections[0]?.id, reference: recordReference(ids.purchase) },
    ])
    expect(expectOk(await store.imports.record(ids.purchase)).record).toMatchObject({ state: 'confirmed' })
  })

  it('un pago visto en la cuenta y en la tarjeta es un solo asiento con dos respaldos', async () => {
    const { store, confirm, ids } = await setup()
    const operation = {
      ...{ type: 'debt_payment', fromAccountId: idOf('bank'), toAccountId: idOf('card') },
      ...{ amountOut: clp(80_000), amountIn: clp(80_000), fee: null },
    }
    const confirmed = expectOk(await confirm(ids.payment, operation, { also: [ids.received] }))
    expect(confirmed.also).toMatchObject([{ recordId: ids.received, result: { ok: true } }])
    expect(store.entries).toHaveLength(1)
    expect(store.evidenceOf(store.entries[0]?.entryId ?? '')).toHaveLength(2)
  })

  it('después de revertirlo se puede corregir y confirmar otra vez, con una clave nueva', async () => {
    const { store, confirm, ids } = await setup()
    for (const attempt of [1, 2, 3]) {
      const amount = clp(10_000 + attempt)
      for (let i = 0; i < 2; i++)
        expect(expectOk(await confirm(ids.purchase, { ...expense, amount })).state).toBe('posted')
      expect(expectOk(await store.imports.record(ids.purchase))).toMatchObject({
        attempt,
        record: { state: 'confirmed' },
      })
      expect(store.entries).toHaveLength(1)
      const [entry] = store.entries
      expect(entry?.idempotency.reference).toBe(recordReference(ids.purchase, attempt))
      expect(entry?.legs[0]?.amount).toEqual(clp(-10_000 - attempt))
      store.reverse(entry?.entryId ?? '')
      expect(expectOk(await store.imports.record(ids.purchase)).record.state).toBe('pending')
    }
  })

  it('exige la cuenta de donde vino y no cuenta dos veces lo anterior a la apertura', async () => {
    const { confirm, ids, store } = await setup({ openedOn: '2026-01-06' })
    expect(await confirm(ids.purchase, { ...expense, accountId: idOf('card') })).toEqual(
      fail('invalid_input', 'account'),
    )
    expect(await confirm(ids.purchase, { ...expense, postedOn: '2026-01-05', occurredOn: '2026-01-05' })).toEqual(
      fail('invalid_input', 'before_opening'),
    )
    expect(store.entries).toHaveLength(0)
  })

  it('tampoco cuenta dos veces lo anterior a la apertura de la otra cuenta', async () => {
    const { confirm, ids, store } = await setup()
    const savings = store.accounts.find(({ accountId }) => accountId === idOf('savings'))
    Object.assign(savings ?? {}, { openedOn: '2026-01-12' })
    const operation = {
      ...{ type: 'own_transfer', fromAccountId: idOf('bank'), toAccountId: idOf('savings') },
      ...{ amountOut: clp(10_000), amountIn: clp(10_000), fee: null },
    }
    expect(await confirm(ids.purchase, operation)).toEqual(fail('invalid_input', 'before_opening'))
    expect(store.entries).toHaveLength(0)
    const after = { occurredOn: '2026-01-12', postedOn: '2026-01-12' }
    expect((await confirm(ids.purchase, { ...operation, ...after })).ok).toBe(true)
  })

  it('uno vinculado o descartado no se registra', async () => {
    const { confirm, ids, store, ports } = await setup()
    const entryId = store.existing('bank', clp(-10_000), '2026-01-06', 'Comercio')
    expectOk(await linkRecord({ recordId: ids.purchase, entryId }, ports))
    expect(await confirm(ids.purchase, expense)).toEqual(fail('already_resolved'))
    expectOk(await store.imports.resolve({ action: 'dismiss', recordId: ids.payment, note: null }))
    expect(await confirm(ids.payment, expense)).toEqual(fail('already_resolved'))
  })

  it('una compra en cuotas registra el total y su plan', async () => {
    const { confirm, ids, store, setInstallmentPlan } = await setup()
    const operation = { type: 'expense', accountId: idOf('card'), amount: clp(60_000) }
    const installments = { count: 3, firstClosingOn: '2026-01-20' }
    const confirmed = expectOk(await confirm(ids.quota, operation, { installments }))
    expect(confirmed.installments).toMatchObject({ ok: true })
    expect(store.entries[0]?.legs[0]?.amount).toEqual(clp(-60_000))
    expect(setInstallmentPlan.mock.calls[0]?.[0]).toMatchObject(installments)
  })

  it('cumple una recurrencia con una clave propia', async () => {
    const { confirm, ids, resolveOccurrence } = await setup()
    const obligation = { kind: 'recurrence', recurrenceId: uuid(50), expectedOn: '2026-01-05' } as const
    expect(expectOk(await confirm(ids.purchase, expense, { obligation })).obligation).toMatchObject({ ok: true })
    expect(resolveOccurrence.mock.calls[0]?.[0]).toMatchObject({
      idempotency: { reference: `${recordReference(ids.purchase)}:ocurrencia` },
      resolution: { state: 'settled' },
    })
  })

  it('un crédito exige que la operación sea el pago de ese crédito', async () => {
    const { confirm, ids } = await setup()
    const obligation = { kind: 'loan', accountId: idOf('loan'), number: 1, expectedOn: '2026-01-05' } as const
    expect(await confirm(ids.purchase, expense, { obligation })).toEqual(fail('invalid_input', 'obligation'))
  })
})

describe('confirmar un estado de cuenta', () => {
  it('lo guarda con su procedencia, sin crear movimientos', async () => {
    const { ids, ports, recordStatement, store } = await setup()
    expectOk(await confirmStatement({ recordId: ids.billed }, ports, now))
    expect(recordStatement.mock.calls[0]?.[0]).toMatchObject({
      ...{ accountId: idOf('card'), closingOn: '2026-01-20', total: clp(20_000), minimum: clp(1_000) },
      idempotency: { source: 'file', reference: recordReference(ids.billed) },
    })
    expect(store.entries).toHaveLength(0)
  })

  it('un movimiento no es un estado de cuenta, ni al revés', async () => {
    const { ids, ports, confirm } = await setup()
    expect((await confirmStatement({ recordId: ids.purchase }, ports, now)).ok).toBe(false)
    expect(await confirm(ids.billed, expense)).toEqual(fail('invalid_input', 'record'))
  })
})
