import { describe, expect, it, vi } from 'vitest'
import { readNumberedActivity } from '@/app/movimientos/read-activity'
import { readMovementPage } from '@/app/movimientos/read-page'
import { flowOf } from '@/components/movements/flow'
import { fail, type Movement, type MovementQuery, money, ok } from '@/contracts'

const query: MovementQuery = {
  accountId: null,
  status: null,
  from: null,
  to: null,
  search: null,
  cursor: null,
  limit: 2,
}
const row = (minor: bigint, kind: Movement['kind'] = 'expense'): Movement => ({
  id: '00000000-0000-4000-8000-000000000001',
  entryId: null,
  accountId: '00000000-0000-4000-8000-000000000002' as Movement['accountId'],
  accountName: 'Cuenta sintética',
  counterAccountName: null,
  category: null,
  status: 'confirmed',
  origin: 'manual',
  kind,
  occurredOn: '2026-12-17',
  postedOn: '2026-12-17',
  description: 'Ejemplo sintético',
  amount: money('CLP', minor),
  quotes: [],
})
function reader(rows: Movement[]) {
  return {
    movements: vi.fn(async (request: MovementQuery) => {
      const from = Number(request.cursor ?? 0)
      const items = rows.slice(from, from + request.limit)
      const end = from + items.length
      return ok({ items, nextCursor: end < rows.length ? String(end) : null })
    }),
  }
}
describe('segmentación de movimientos por efecto de cuenta', () => {
  it('incluye abonos de transferencias y pagos de deuda sin llamarlos ingresos', async () => {
    const source = reader([row(-10n), row(20n, 'own_transfer'), row(30n, 'debt_payment')])
    const result = await readMovementPage(query, 'credits', source)
    expect(result.ok && result.value.items.map((item) => item.kind)).toEqual(['own_transfer', 'debt_payment'])
  })
  it('conserva coincidencias y cursor al llenar páginas con signos mezclados', async () => {
    const source = reader([-1n, -2n, 3n, -4n, 5n, 6n].map((n) => row(n)))
    const first = await readMovementPage(query, 'credits', source)
    expect(first).toMatchObject({
      ok: true,
      value: { items: [{ amount: { minor: '3' } }, { amount: { minor: '5' } }], nextCursor: '5' },
    })
    const next = await readMovementPage({ ...query, cursor: '5' }, 'credits', source)
    expect(next).toMatchObject({ ok: true, value: { items: [{ amount: { minor: '6' } }], nextCursor: null } })
  })
  it('no clasifica cero como abono ni cargo', async () => {
    const source = reader([row(0n), row(-1n, 'own_transfer'), row(2n, 'refund')])
    expect(await readMovementPage(query, 'debits', source)).toMatchObject({
      ok: true,
      value: { items: [{ amount: { minor: '-1' } }], nextCursor: null },
    })
  })
  it('acota lecturas y permite continuar cuando un tramo no tiene coincidencias', async () => {
    const source = reader(Array.from({ length: 40 }, () => row(-1n)))
    expect(await readMovementPage(query, 'credits', source)).toEqual(ok({ items: [], nextCursor: '10' }))
    expect(source.movements).toHaveBeenCalledTimes(5)
  })
  it('respeta los filtros y propaga errores sin convertirlos en una lista vacía', async () => {
    const source = { movements: vi.fn(async () => fail('unavailable')) }
    const filtered = { ...query, status: 'confirmed' as const, from: '2026-12-01' }
    expect(await readMovementPage(filtered, 'credits', source)).toEqual(fail('unavailable'))
    expect(source.movements).toHaveBeenCalledWith(filtered)
    expect(flowOf('abonos')).toBe('credits')
    expect(flowOf('cargos')).toBe('debits')
  })
})

it('abre una página anterior por número conservando el filtro por signo', async () => {
  const source = reader([1n, -2n, -3n, 4n, -5n, 6n, -7n, -8n, -9n].map((minor) => row(minor)))
  const third = await readNumberedActivity(query, 'debits', source, 3)
  expect(third).toMatchObject({
    ok: true,
    value: { items: [{ amount: { minor: '-8' } }, { amount: { minor: '-9' } }], nextCursor: null },
  })
  const second = await readNumberedActivity(query, 'debits', source, 2)
  expect(second).toMatchObject({
    ok: true,
    value: { items: [{ amount: { minor: '-5' } }, { amount: { minor: '-7' } }] },
  })
})
