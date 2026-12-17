import './dialog-presentation'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SaldoSession } from '@/application/ports'
import {
  type Availability,
  money,
  type OccurrenceView,
  ok,
  type PlanningBasis,
  type UnlinkedMovement,
} from '@/contracts'
import { resolveOccurrence, saveRecurrence, submit } from '../../../src/app/_forms/submit'
import { agendaOf } from '../../../src/app/planificacion/agenda'
import { Agenda } from '../../../src/app/planificacion/view'

const ACCOUNT = '00000000-0000-4000-8001-000000000001'
const ID = '00000000-0000-4000-8004-000000000001'
const ENTRY = '00000000-0000-4000-8003-000000000001'

const movement = {
  entryId: ENTRY,
  kind: 'expense',
  accountId: ACCOUNT,
  occurredOn: '2026-11-06',
  description: 'Pago sintético',
} as UnlinkedMovement
const occurrence = (expectedOn: string, state: OccurrenceView['state'], candidates: string[] = []) =>
  ({
    recurrenceId: ID,
    expectedOn,
    date: expectedOn,
    kind: 'expense',
    description: 'Arriendo sintético',
    state,
    amount: { state: 'unknown', reasons: ['not_tracked'] },
    candidates: candidates.map((entryId) => ({ entryId, exact: false })),
  }) as unknown as OccurrenceView
const planning = {
  basis: {
    movements: [movement],
    loans: [],
    recurrences: [{ id: ID, versions: [{ unit: 'CLF' }] }],
  } as unknown as PlanningBasis,
  availability: { today: '2026-12-14', until: '2027-01-14', payments: [], possiblyPaid: [] } as unknown as Availability,
  occurrences: [occurrence('2026-11-05', 'review', [ENTRY]), occurrence('2027-01-05', 'expected')],
}

const form = (fields: Record<string, string>) => {
  const data = new FormData()
  for (const [name, value] of Object.entries({ reference: 'r1', ...fields })) data.set(name, value)
  return data
}

describe('cronología', () => {
  const items = agendaOf(planning, new Map())

  it('muestra el estado de cada ocurrencia en orden', () => {
    expect(items.map(({ on, status }) => [on, status])).toEqual([
      ['2026-11-05', 'review'],
      ['2027-01-05', 'expected'],
    ])
  })

  it('ofrece vincular y confirmar, y no muestra cero por un importe desconocido', () => {
    const html = renderToStaticMarkup(createElement(Agenda, { items }))
    expect(html).toContain('Pago sintético')
    expect(html).toContain('Confirmar sin pagar')
    expect(html).toContain('Sin dato')
    // Sin importe conocido, se confirma igualmente en la unidad de la recurrencia.
    expect(html).toContain('name="unit" value="CLF"')
    expect(html).not.toContain('$0')
  })

  it('omite una ocurrencia sin registrar movimientos', async () => {
    const resolve = vi.fn(async () => ok({ outcome: 'created' as const, recurrenceId: ID }))
    const app = { planning: { resolveOccurrence: resolve } } as unknown as SaldoSession
    const fields = { recurrenceId: ID, expectedOn: '2026-11-05', state: 'skipped', note: '' }
    expect(await submit(app, form(fields), resolveOccurrence)).toEqual({ status: 'done', message: 'Omitida.' })
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ resolution: { state: 'skipped', note: null } }))
  })

  it('conserva el día 31 pactado al modificar en un mes corto', async () => {
    const save = vi.fn(async () => ok({ outcome: 'created' as const, recurrenceId: ID }))
    const app = { planning: { saveRecurrence: save } } as unknown as SaldoSession
    const fields = {
      recurrenceId: ID,
      kind: 'expense',
      description: 'Cuota sintética',
      accountId: ACCOUNT,
      unit: 'CLP',
      amount: '12.000',
      frequency: 'month:1',
      day: '31',
      startsOn: '2027-02-28',
    }
    expect((await submit(app, form(fields), saveRecurrence)).status).toBe('done')
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        frequency: { period: 'month', every: 1, day: 31 },
        expected: { kind: 'fixed', amount: money('CLP', 12_000n) },
      }),
    )
  })
})
