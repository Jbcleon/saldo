import { describe, expect, it } from 'vitest'
import { readyPurchases } from '@/application/ingestion/batch-review'
import { type ConfirmRecord, confirmRecord } from '@/application/ingestion/review'
import { type CategoryRule, ok, ReceiveImportRequestSchema, type SourceMovement } from '@/contracts'
import { proposeAll } from '@/domain/reconciliation'
import { expectOk, idOf } from '../domain/support'
import { accountOf, clp, MemoryStore, now, planningOf, uuid } from './support'

const amount = clp(12_345)
const movement: SourceMovement = {
  externalId: null,
  occurredOn: '2026-01-10',
  postedOn: '2026-01-10',
  direction: 'out',
  amount,
  original: null,
  description: 'Compra Comercio Ficticio',
  nature: 'purchase',
  installment: null,
  locator: 'Mensaje',
}

async function setup() {
  const store = new MemoryStore([accountOf('bank')])
  const receive = async (key: string, change: Partial<SourceMovement> = {}, linked = true) =>
    expectOk(
      await store.imports.receive(
        ReceiveImportRequestSchema.parse({
          connection: { channel: 'email', provider: 'outlook' },
          institutionId: 'ejemplo',
          sourceId: 'ejemplo.aviso',
          adapterVersion: 1,
          document: { key, name: 'Compra de ejemplo', issuedOn: null },
          sections: [
            {
              account: { unit: 'CLP', ref: linked ? '0123' : null, products: ['checking', 'demand'] },
              accountId: linked ? idOf('bank') : null,
              records: [{ key, content: { type: 'movement', movement: { ...movement, ...change } } }],
            },
          ],
          notices: [],
        }),
      ),
    )
  const list = async (through?: string) => {
    const basis = expectOk(await store.imports.basis())
    return readyPurchases(
      { ...basis, ...(through ? { balanceCuts: [{ accountId: idOf('bank'), through }] } : {}) },
      proposeAll(basis, planningOf()),
    )
  }
  const confirm = (request: ConfirmRecord) =>
    confirmRecord(
      request,
      { ...store, planning: { basis: async () => ok(planningOf()) } } as unknown as Parameters<typeof confirmRecord>[1],
      now,
    )
  return { store, receive, list, confirm }
}

describe('compras claras para confirmar en lote', () => {
  it('usa el confirmador idempotente y conserva sin categoría una compra sin regla', async () => {
    const { store, receive, list, confirm } = await setup()
    await receive('compra')
    const [purchase] = await list()
    if (!purchase) throw new Error('esperábamos una compra vinculada')
    expect(purchase).toMatchObject({
      splits: [],
      operation: { type: 'expense', accountId: idOf('bank'), amount },
    })
    expect(expectOk(await confirm(purchase)).state).toBe('posted')
    expect(expectOk(await confirm(purchase)).state).toBe('posted')
    expect(store.entries).toHaveLength(1)
    expect(await list()).toEqual([])
  })

  it('mantiene fuera los movimientos anteriores o del mismo día del corte', async () => {
    const { receive, list } = await setup()
    await receive('compra')
    expect(await list('2026-01-10')).toEqual([])
    expect(await list('2026-01-11')).toEqual([])
    expect(await list('2026-01-09')).toHaveLength(1)
  })

  it('deja fuera compras con montos similares por conciliar y compras sin cuenta', async () => {
    const { receive, list } = await setup()
    await receive('asignada')
    await receive('sin-cuenta', {}, false)
    await receive('en-cuotas', { amount: clp(7_500), installment: { part: 'whole', count: 3 } })
    expect(await list()).toEqual([])
  })

  it('solo propone como categoría la de una regla existente de la persona', async () => {
    const { store, receive, list } = await setup()
    await receive('compra')
    const categoryId = uuid(4) as CategoryRule['categoryId']
    store.rules.push({
      id: uuid(5),
      categoryId,
      enabled: true,
      contains: 'Ficticio',
      direction: 'out',
      institutionId: null,
      accountId: idOf('bank'),
    })
    expect((await list())[0]?.splits).toEqual([{ categoryId, amount }])
  })
})
