import { describe, expect, it, vi } from 'vitest'
import { importDocument } from '@/application/ingestion/documents'
import type { AccountId, CategoryRule, ImportProposal, PlanningBasis, SourceMovement } from '@/contracts'
import { proposeAll } from '@/domain/reconciliation'
import { CATALOG } from '@/infrastructure/ingestion/catalog'
import { accountRows, cardPdf, cardRows, workbook } from '../../../scripts/ingestion/documents'
import { type AccountKey, expectOk, idOf } from '../domain/support'
import { accountOf, clp, MemoryStore, planningOf, uuid } from './support'

// Cada documento se lee en un hilo nuevo, que tarda en partir si el equipo está ocupado.
vi.setConfig({ testTimeout: 30_000 })

type Draft = Partial<SourceMovement> & { account?: AccountKey | null; document?: string }
const CATEGORY = uuid(900) as CategoryRule['categoryId']

/** Recibe movimientos sueltos; los que comparten `document` vienen del mismo. */
async function setup(
  drafts: Draft[],
  store = new MemoryStore([accountOf('bank'), accountOf('card'), accountOf('savings')]),
) {
  const documents = new Map<string, Draft[]>()
  for (const draft of drafts) {
    const name = draft.document ?? 'a'
    documents.set(name, [...(documents.get(name) ?? []), draft])
  }
  const ids: string[] = []
  for (const [name, items] of documents) {
    const sections = items.map(({ account = 'bank', document: _, ...movement }, index) => ({
      account: { ref: null, unit: 'CLP' as const, products: ['checking', 'credit_card', 'savings'] as const },
      accountId: account === null ? null : idOf(account),
      records: [
        {
          key: `${name}-${index}`,
          content: {
            type: 'movement' as const,
            movement: {
              ...{ externalId: null, occurredOn: '2026-01-10', postedOn: '2026-01-10', direction: 'out' as const },
              ...{ amount: clp(10_000), original: null, description: 'Comercio Ficticio', nature: 'purchase' as const },
              ...{ installment: null, locator: `fila ${index + 1}`, ...movement },
            },
          },
        },
      ],
    }))
    expectOk(
      await store.imports.receive({
        connection: { channel: 'file', provider: 'archivos' },
        ...{ institutionId: 'ejemplo', sourceId: 'ejemplo.cartola', adapterVersion: 1, notices: [] },
        document: { key: name, name, issuedOn: null },
        sections,
      } as unknown as Parameters<typeof store.imports.receive>[0]),
    )
  }
  ids.push(...store.records.map(({ id }) => id))
  const propose = async (planning: PlanningBasis = planningOf()): Promise<ImportProposal[]> =>
    proposeAll(expectOk(await store.imports.basis()), planning)
  return { store, ids, propose }
}

describe('conciliar con lo registrado', () => {
  it('fecha y descripción juntas son una coincidencia fuerte; el importe solo, una posibilidad', async () => {
    const { store, propose } = await setup([{}])
    const same = store.existing('bank', clp(-10_000), '2026-01-09', 'COMERCIO FICTICIO SPA')
    const other = store.existing('bank', clp(-10_000), '2026-01-10', 'Panadería')
    store.existing('bank', clp(-10_001), '2026-01-10', 'Comercio Ficticio')
    store.existing('bank', clp(10_000), '2026-01-10', 'Comercio Ficticio')
    store.existing('card', clp(-10_000), '2026-01-10', 'Comercio Ficticio')
    store.existing('bank', clp(-10_000), '2025-12-20', 'Comercio Ficticio')
    expect((await propose())[0]?.matches).toEqual([
      { entryId: same, strength: 'strong', signals: ['date', 'description'] },
      { entryId: other, strength: 'possible', signals: ['date'] },
    ])
  })

  it('dos avisos de la misma fuente son dos hechos: parecerse no basta para una coincidencia fuerte', async () => {
    const { store, propose, ids } = await setup([
      { document: 'ayer' },
      { document: 'hoy', occurredOn: '2026-01-11', postedOn: '2026-01-11' },
    ])
    const entryId = store.existing('bank', clp(-10_000), '2026-01-10', 'Comercio Ficticio')
    expectOk(await store.imports.resolve({ action: 'link', recordId: ids[0] ?? '', entryId }))
    expect((await propose())[0]?.matches).toMatchObject([{ entryId, strength: 'possible' }])
  })

  it('con dos candidatos parejos ninguno es fuerte', async () => {
    const { store, propose } = await setup([{}])
    store.existing('bank', clp(-10_000), '2026-01-10', 'Comercio Ficticio')
    store.existing('bank', clp(-10_000), '2026-01-10', 'Comercio Ficticio')
    expect((await propose())[0]?.matches.map(({ strength }) => strength)).toEqual(['possible', 'possible'])
  })

  it('dos filas iguales para un solo asiento tampoco, y la segunda deja de proponerlo al vincular la primera', async () => {
    const { store, propose, ids } = await setup([{}, {}])
    const entryId = store.existing('bank', clp(-10_000), '2026-01-10', 'Comercio Ficticio')
    expect((await propose()).map(({ matches }) => matches[0]?.strength)).toEqual(['possible', 'possible'])
    expectOk(await store.imports.resolve({ action: 'link', recordId: ids[0] ?? '', entryId }))
    expect((await propose()).map(({ matches }) => matches)).toEqual([[]])
    const second = await store.imports.resolve({ action: 'link', recordId: ids[1] ?? '', entryId })
    expect(second).toMatchObject({ error: { code: 'already_resolved' } })
  })

  it('el mismo hecho en otro documento se avisa y no se fusiona', async () => {
    const { propose, ids } = await setup([{ document: 'correo' }, { document: 'cartola', postedOn: '2026-01-12' }])
    expect((await propose()).map(({ duplicates }) => duplicates)).toEqual([[ids[1]], [ids[0]]])
    const { propose: rows } = await setup([{}, {}])
    expect((await rows()).map(({ duplicates }) => duplicates)).toEqual([[], []])
  })
})

describe('cuotas', () => {
  const quota = (number: number, total: number | null, amount: number) => ({
    ...{ account: 'card' as const, amount: clp(amount), occurredOn: '2026-01-10' },
    installment: { part: 'one' as const, number, count: 3, total: total === null ? null : clp(total) },
  })

  it('una cuota respalda su compra aunque haya sido meses antes', async () => {
    const { store, propose } = await setup([quota(2, 100_000, 33_333), quota(1, null, 33_334), quota(3, null, 33_000)])
    const entryId = store.existing('card', clp(-100_000), '2025-11-05', 'Comercio Ficticio', { installments: 3 })
    store.existing('card', clp(-100_000), '2025-11-05', 'Comercio Ficticio', { installments: 6 })
    store.existing('card', clp(-33_333), '2026-01-10', 'Comercio Ficticio')
    const [known, unknown, wrong] = await propose()
    expect(known?.matches).toEqual([{ entryId, strength: 'strong', signals: ['installments', 'description'] }])
    expect(known?.blockers).toEqual([])
    // 100.000 en tres: la primera lleva el peso que sobra.
    expect(unknown?.matches[0]?.entryId).toBe(entryId)
    expect(unknown?.blockers).toEqual(['installment_total_missing'])
    expect(wrong?.matches).toEqual([])
  })
})

describe('qué sería si es nuevo', () => {
  const cases: [Draft, ImportProposal['operation'], ImportProposal['blockers']][] = [
    [{}, 'expense', []],
    [{ direction: 'in', nature: 'deposit' }, 'income', []],
    [{ direction: 'in', nature: 'refund' }, 'refund', []],
    [{ nature: 'withdrawal' }, 'own_transfer', []],
    [{ nature: 'transfer' }, 'expense', []],
    [{ nature: 'card_payment' }, 'debt_payment', []],
    [{ account: 'card' }, 'expense', []],
    [{ account: 'card', nature: 'fee' }, 'expense', []],
    [{ account: 'card', direction: 'in', nature: 'card_payment' }, 'debt_payment', []],
    // Un abono sin explicación puede ser un pago o una devolución: elige la persona.
    [{ account: 'card', direction: 'in', nature: 'other' }, null, []],
    [{ account: 'card', nature: 'withdrawal' }, null, ['operation_unsupported']],
    [{ account: 'card', nature: 'interest' }, null, ['operation_unsupported']],
    [{ account: null }, null, ['account_missing']],
    [{ occurredOn: '2025-11-30', postedOn: '2025-11-30' }, 'expense', ['before_opening']],
  ]
  it.each(cases)('%o', async (draft, operation, blockers) => {
    const { propose } = await setup([draft])
    expect((await propose())[0]).toMatchObject({ operation, blockers })
  })

  it('los dos lados de una transferencia propia se encuentran', async () => {
    const { propose, ids } = await setup([
      { nature: 'transfer' },
      { account: 'savings', direction: 'in', nature: 'deposit', occurredOn: '2026-01-11', postedOn: '2026-01-11' },
      { account: 'card', direction: 'in', nature: 'card_payment', amount: clp(99) },
    ])
    const [out, into, payment] = await propose()
    expect(out).toMatchObject({ operation: 'own_transfer', counterparts: [ids[1]] })
    expect(into).toMatchObject({ operation: 'own_transfer', counterparts: [ids[0]] })
    expect(payment?.counterparts).toEqual([])
  })

  it('avisa si el hecho es anterior a la apertura de la otra cuenta, y no si puede ser otra', async () => {
    const late = accountOf('savings', { openedOn: '2026-01-12' })
    const other = { direction: 'in', nature: 'deposit' } as const
    const drafts: Draft[] = [{ nature: 'transfer' }, { account: 'savings', ...other }]
    const { propose } = await setup(drafts, new MemoryStore([accountOf('bank'), late]))
    expect((await propose()).map(({ blockers }) => blockers)).toEqual([['before_opening'], ['before_opening']])
    const open = new MemoryStore([accountOf('bank'), late, accountOf('card')])
    const { propose: again } = await setup([...drafts, { account: 'card', ...other }], open)
    expect((await again())[0]).toMatchObject({ blockers: [], counterparts: [expect.any(String), expect.any(String)] })
  })

  it('una compra y un abono del mismo importe no son una transferencia', async () => {
    const { propose } = await setup([{}, { account: 'savings', direction: 'in', nature: 'deposit' }])
    expect((await propose()).map(({ counterparts }) => counterparts)).toEqual([[], []])
  })
})

describe('categorías y obligaciones', () => {
  const rule = (extra: Partial<CategoryRule>): CategoryRule => ({
    ...{ id: uuid(1), contains: 'comercio', direction: null, institutionId: null, accountId: null, enabled: true },
    ...{ categoryId: CATEGORY, ...extra },
  })

  it('gana la regla más específica, y una desactivada no propone', async () => {
    const { store, propose } = await setup([{ description: 'CÓMERCIO Ficticio' }, { account: 'card' }])
    store.rules.push(
      rule({ id: uuid(1) }),
      rule({ id: uuid(2), accountId: idOf('card') as AccountId }),
      rule({ id: uuid(3), contains: 'comercio ficticio', enabled: false }),
      rule({ id: uuid(4), contains: 'comercio f', direction: 'in' }),
    )
    expect((await propose()).map(({ category }) => category?.ruleId)).toEqual([uuid(1), uuid(2)])
  })

  it('reconoce el pago de una recurrencia y la cuota de un crédito', async () => {
    const recurrence = {
      ...{ id: uuid(50), endsOn: null, resolved: [] },
      versions: [
        {
          ...{ kind: 'expense', description: 'Gimnasio', accountId: idOf('bank'), categoryId: null, unit: 'CLP' },
          ...{ expected: { kind: 'fixed', amount: clp(10_000) }, frequency: { period: 'month', every: 1, day: 9 } },
          ...{ startsOn: '2026-01-09', toleranceDays: 3 },
        },
      ],
    }
    const loan = {
      ...{ accountId: idOf('loan'), asOf: '2026-01-01', source: 'issuer', settled: [] },
      installments: [{ number: 4, dueOn: '2026-01-12', total: clp(10_000), breakdown: null }],
    }
    const planning = planningOf({ recurrences: [recurrence], loans: [loan] } as unknown as PlanningBasis)
    const { propose } = await setup([{}, { nature: 'loan_payment' }])
    const [expense, payment] = await propose(planning)
    expect(expense?.obligations).toEqual([
      { ref: { kind: 'recurrence', recurrenceId: uuid(50), expectedOn: '2026-01-09' }, exact: true },
    ])
    expect(payment?.obligations).toEqual([
      { ref: { kind: 'loan', accountId: idOf('loan'), number: 4, expectedOn: '2026-01-12' }, exact: true },
    ])
  })
})

it('una cartola y un estado de cuenta se concilian entre sí', async () => {
  const store = new MemoryStore([accountOf('bank'), accountOf('card')])
  const load = async (bytes: Uint8Array, account: AccountKey) =>
    expectOk(
      await importDocument(
        { name: 'a', bytes, institutionId: null, accounts: [idOf(account)] },
        { ...CATALOG, imports: store.imports },
      ),
    )
  const card = { closingOn: '2026-01-20', dueOn: '2026-02-05', card: '4321', pending: 80_000, minimum: 0 }
  const charges = [{ on: '2026-01-05', description: 'Pago cancelado', amount: -80_000 }]
  const movements = [{ on: '2026-01-05', description: 'PAGO TARJETA DE CREDITO', amount: -80_000 }]
  const statement = { issuedOn: '2026-01-10', account: '0012340099', opening: 500_000, movements }
  await load(workbook({ a: accountRows(statement) }, 'xls'), 'bank')
  await load(cardPdf({ ...card, charges }), 'card')
  const proposals = proposeAll(expectOk(await store.imports.basis()), planningOf())
  expect(proposals.map(({ operation, counterparts }) => [operation, counterparts.length])).toEqual([
    ['debt_payment', 1],
    ['debt_payment', 1],
    [null, 0],
  ])
  // La misma tarjeta en la planilla: el estado de cuenta es el mismo y el pago también.
  await importDocument(
    {
      ...{ name: 'b', institutionId: null, accounts: [idOf('card'), null] },
      bytes: workbook({ a: cardRows({ ...card, charges }, []) }, 'xls'),
    },
    { ...CATALOG, imports: store.imports },
  )
  expect(store.records).toHaveLength(3)
})
