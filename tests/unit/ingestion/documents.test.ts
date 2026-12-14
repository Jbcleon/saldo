import { describe, expect, it, vi } from 'vitest'
import { importDocument, inspectDocument, MAX_DOCUMENT_BYTES } from '@/application/ingestion/documents'
import type { AccountId } from '@/contracts'
import { CATALOG } from '@/infrastructure/ingestion/catalog'
import { type AccountStatement, accountRows, cardRows, csv, ofx, workbook } from '../../../scripts/ingestion/documents'
import { expectOk, idOf } from '../domain/support'
import { accountOf, MemoryStore } from './support'

// Cada documento se lee en un hilo nuevo, que tarda en partir si el equipo está ocupado.
vi.setConfig({ testTimeout: 30_000 })

const first: AccountStatement = {
  ...{ issuedOn: '2026-01-10', account: '0012340099', opening: 500_000 },
  movements: [
    { on: '2026-01-05', description: 'TRASPASO A: Persona Inventada', amount: -10_000 },
    { on: '2026-01-05', description: 'TRASPASO A: Persona Inventada', amount: -10_000 },
    { on: '2026-01-10', description: 'Compra Comercio Ficticio', amount: -5_000 },
  ],
}
/** Se superpone con la anterior: trae el mismo día 10, con otra compra igual que se hizo más tarde. */
const second: AccountStatement = {
  ...{ issuedOn: '2026-01-15', account: '0012340099', opening: 480_000 },
  movements: [
    { on: '2026-01-10', description: 'Compra Comercio Ficticio', amount: -5_000 },
    { on: '2026-01-10', description: 'Compra Comercio Ficticio', amount: -5_000 },
    { on: '2026-01-12', description: 'Abono Persona Ejemplo', amount: 70_000 },
  ],
}
const setup = (store = new MemoryStore()) => ({
  store,
  load: (bytes: Uint8Array, accounts: (AccountId | null)[] = [idOf('bank')], name = 'cartola.xls') =>
    importDocument({ name, bytes, institutionId: null, accounts }, { ...CATALOG, imports: store.imports }),
})

describe('recibir un documento', () => {
  it('repetir el mismo archivo no agrega nada, aunque cambie de nombre', async () => {
    const { load, store } = setup()
    const bytes = workbook({ a: accountRows(first) }, 'xls')
    const created = expectOk(await load(bytes))
    expect(created).toMatchObject({ outcome: 'created', added: 3, known: 0 })
    expect(expectOk(await load(bytes, undefined, 'copia.xls'))).toMatchObject({
      ...{ outcome: 'replayed', batchId: created.batchId, added: 3 },
    })
    expect(store.records).toHaveLength(3)
  })

  it('dos filas iguales son dos hechos, y las de un período repetido se reconocen', async () => {
    const { load, store } = setup()
    expectOk(await load(workbook({ a: accountRows(first) }, 'xls')))
    expect(expectOk(await load(workbook({ a: accountRows(second) }, 'xls')))).toMatchObject({ added: 2, known: 1 })
    const bought = store.records.filter(
      ({ content }) => content.type === 'movement' && content.movement.description.startsWith('Compra'),
    )
    expect(bought).toHaveLength(2)
  })

  it('la misma cartola en otro formato se reconoce movimiento por movimiento', async () => {
    const { load } = setup()
    expectOk(await load(workbook({ a: accountRows(first) }, 'xls')))
    expect(expectOk(await load(csv(accountRows(first))))).toMatchObject({ outcome: 'created', added: 0, known: 3 })
  })

  it('un movimiento descartado no vuelve al importar otra vez su período', async () => {
    const { load, store } = setup()
    expectOk(await load(workbook({ a: accountRows(first) }, 'xls')))
    const recordId = store.records[0]?.id ?? ''
    expectOk(await store.imports.resolve({ action: 'dismiss', recordId, note: null }))
    expect(expectOk(await load(csv(accountRows(first))))).toMatchObject({ added: 0 })
    expect(expectOk(await store.imports.basis()).pending).toHaveLength(2)
  })

  it('cada sección va a su cuenta y una se puede dejar fuera', async () => {
    const card = { closingOn: '2026-01-10', dueOn: '2026-01-25', card: '4321', pending: 0, minimum: 1_000 }
    const charges = [{ on: '2026-01-04', description: 'Comercio Ficticio', amount: 24_990 }]
    const foreign = [{ on: '2026-01-06', description: 'Servicio Ejemplo', country: 'US', cents: 1_299 }]
    const bytes = workbook({ a: cardRows({ ...card, charges }, foreign) }, 'xls')
    const store = new MemoryStore([accountOf('card'), accountOf('dollarCard')])
    const { load } = setup(store)
    // Un movimiento y el estado de cuenta de la tarjeta en pesos.
    expect(expectOk(await load(bytes, [idOf('card'), null]))).toMatchObject({ added: 2 })
    expect(new Set(store.records.map(({ accountId }) => accountId))).toEqual(new Set([idOf('card')]))
    // La que se dejó fuera se puede importar después; la otra no se repite, ni siquiera con otra cuenta.
    expect(expectOk(await load(bytes, [idOf('bank'), idOf('dollarCard')]))).toMatchObject({
      ...{ outcome: 'created', added: 2, known: 2 },
    })
    expect(store.records.map(({ accountId }) => accountId)).toEqual(
      ['card', 'card', 'dollarCard', 'dollarCard'].map((key) => idOf(key as 'card')),
    )
    expect(expectOk(await load(bytes, [idOf('card'), idOf('dollarCard')]))).toMatchObject({ outcome: 'replayed' })
    expect((await load(bytes, [idOf('card')])).ok).toBe(false)
    expect((await load(bytes, [null, null])).ok).toBe(false)
  })

  it('los mismos movimientos en dos cuentas son hechos distintos', async () => {
    const { load, store } = setup(
      new MemoryStore([accountOf('bank'), accountOf('savings', { productKind: 'checking' })]),
    )
    expectOk(await load(csv(accountRows(first))))
    const other = { ...first, account: '0055667788' }
    expect(expectOk(await load(csv(accountRows(other)), [idOf('savings')]))).toMatchObject({ added: 3, known: 0 })
    expect(new Set(store.records.map(({ key }) => key)).size).toBe(6)
  })

  it('no guarda el archivo ni un número completo', async () => {
    const { load, store } = setup()
    const movements = [{ on: '2026-01-05', description: 'Transferencia 1234 5678 9012 a cuenta', amount: -1_000 }]
    expectOk(await load(ofx({ ...first, movements })))
    const stored = JSON.stringify([store.records, store.batches])
    expect(stored).toContain('****9012')
    expect(stored).not.toMatch(/1234 ?5678|0012340099/)
  })

  it('rechaza lo vacío, lo enorme y lo que no reconoce, sin recibir nada', async () => {
    const { load, store } = setup()
    const inspect = (bytes: Uint8Array) => inspectDocument({ name: 'a', bytes, institutionId: null }, CATALOG)
    expect(await load(new Uint8Array())).toMatchObject({ error: { code: 'document_unreadable' } })
    expect(await inspect(new Uint8Array(MAX_DOCUMENT_BYTES + 1))).toMatchObject({
      error: { code: 'document_unreadable' },
    })
    expect(await load(new TextEncoder().encode('a;b\n1;2'))).toMatchObject({ error: { code: 'format_unrecognized' } })
    expect(store.batches).toHaveLength(0)
  })
})
