import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SaldoSession } from '@/application/ports'
import { type Availability, type Movement, money, ok, type PlanningBasis, RecurrenceSchema } from '@/contracts'
import { resolveOccurrence, saveRecurrence, submit } from '../../../src/app/_forms/submit'
import { agendaOf, candidatesSince } from '../../../src/app/planificacion/agenda'
import { Agenda } from '../../../src/app/planificacion/view'

const ACCOUNT = '00000000-0000-4000-8001-000000000001'
const ID = '00000000-0000-4000-8004-000000000001'
const ENTRY = '00000000-0000-4000-8003-000000000001'

const recurrence = RecurrenceSchema.parse({
  id: ID,
  versions: [
    {
      kind: 'expense',
      description: 'Arriendo sintético',
      accountId: ACCOUNT,
      categoryId: null,
      unit: 'CLP',
      expected: { kind: 'variable', estimate: null },
      frequency: { period: 'month', every: 1, day: 5 },
      toleranceDays: 3,
      startsOn: '2026-11-01',
    },
  ],
  endsOn: null,
  resolved: [{ expectedOn: '2026-12-05', resolution: { state: 'skipped', note: null } }],
})
const basis = { recurrences: [recurrence], loans: [] } as unknown as PlanningBasis
const availability = { today: '2026-12-14', until: '2027-01-14', payments: [] } as unknown as Availability
const movement = {
  id: ENTRY,
  entryId: ENTRY,
  kind: 'expense',
  status: 'confirmed',
  accountId: ACCOUNT,
  occurredOn: '2026-11-06',
  description: 'Pago sintético',
} as Movement

const form = (fields: Record<string, string>) => {
  const data = new FormData()
  for (const [name, value] of Object.entries({ reference: 'r1', ...fields })) data.set(name, value)
  return data
}

describe('cronología', () => {
  const items = agendaOf(basis, availability, [movement], new Map())

  it('distingue omitido, pendiente de confirmar y esperado, en orden', () => {
    expect(items.map(({ on, status }) => [on, status])).toEqual([
      ['2026-11-05', 'unconfirmed'],
      ['2026-12-05', 'skipped'],
      ['2027-01-05', 'expected'],
    ])
    expect(candidatesSince(basis, availability.until)).toBe('2026-10-21')
  })

  it('ofrece el movimiento cercano y no muestra cero por un importe desconocido', () => {
    const html = renderToStaticMarkup(createElement(Agenda, { items }))
    expect(html).toContain('Pago sintético')
    expect(html).toContain('Sin dato')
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
