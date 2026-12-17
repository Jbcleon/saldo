import './dialog-presentation'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SaldoSession } from '@/application/ports'
import { fail, GoalProgressSchema, GoalSchema, money, ok } from '@/contracts'
import { saveGoal, setGoalStatus, setReserve, submit } from '../../../src/app/_forms/submit'
import { Goals } from '../../../src/app/metas/view'

const ACCOUNT = '00000000-0000-4000-8001-000000000001'
const GOAL = '00000000-0000-4000-8004-000000000001'
const clp = (minor: bigint) => money('CLP', minor)
const goal = GoalSchema.parse({
  id: GOAL,
  name: 'Viaje sintético',
  target: clp(400_000n),
  targetOn: '2027-06-01',
  covers: null,
  status: 'active',
  closedOn: null,
  reserves: [{ accountId: ACCOUNT, amount: clp(100_000n) }],
})
const progress = GoalProgressSchema.parse({
  goalId: GOAL,
  name: goal.name,
  target: goal.target,
  targetOn: goal.targetOn,
  covers: null,
  status: 'active',
  closedOn: null,
  reserved: { state: 'known', value: clp(100_000n) },
  remaining: { state: 'known', value: clp(300_000n) },
  monthly: { state: 'known', value: clp(50_000n) },
})
const account = { id: ACCOUNT, name: 'Ahorro sintético', unit: 'CLP', productKind: 'savings', status: 'open' }

const form = (fields: Record<string, string>) => {
  const data = new FormData()
  for (const [name, value] of Object.entries({ reference: 'r1', ...fields })) data.set(name, value)
  return data
}
const app = (planning: object) =>
  ({ planning, reader: { accounts: async () => ok([account]) } }) as unknown as SaldoSession

const render = (goals = [goal]) =>
  renderToStaticMarkup(
    createElement(Goals, { goals, progress: [progress], accounts: [account as never], obligations: [] }),
  ).replaceAll('<wbr/>', '')

describe('metas', () => {
  it('muestra el avance y ofrece el detalle en una consulta', () => {
    const html = render()
    expect(html).toContain('style="width:25%"')
    expect(html).toContain('$300.000')
    expect(html).toContain('Apartado en Ahorro sintético')
    expect(html).toContain('Lo apartado vuelve a estar libre.')
    expect(html).toContain('Cancelar la meta')
    expect(html).toContain('aria-haspopup="dialog"')
  })

  it('sin metas explica para qué sirven', () => {
    expect(render([])).toContain('Crea una meta para apartar dinero.')
  })

  it('crea una meta sin inventar un objetivo', async () => {
    const save = vi.fn(async () => ok({ outcome: 'created' as const, goalId: GOAL }))
    const fields = { name: 'Colchón', target: '', unit: 'CLP', targetOn: '', covers: '' }
    const state = await submit(app({ saveGoal: save }), form(fields), saveGoal)
    expect(state).toEqual({ status: 'done', message: 'Meta guardada.' })
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ goalId: null, target: null }))
  })

  it('cerrar una meta exige confirmarlo y reactivarla no', async () => {
    const set = vi.fn(async () => ok({ outcome: 'created' as const, goalId: GOAL }))
    const session = app({ setGoalStatus: set })
    const close = { goalId: GOAL, status: 'cancelled' }
    expect((await submit(session, form(close), setGoalStatus)).status).toBe('error')
    expect(set).not.toHaveBeenCalled()
    expect((await submit(session, form({ ...close, confirm: 'on' }), setGoalStatus)).status).toBe('done')
    expect((await submit(session, form({ goalId: GOAL, status: 'active' }), setGoalStatus)).status).toBe('done')
  })

  it('fija el total apartado y con cero lo libera', async () => {
    const reserve = vi.fn(async () => ok({ outcome: 'created' as const, goalId: GOAL }))
    const state = await submit(
      app({ setReserve: reserve }),
      form({ goalId: GOAL, accountId: ACCOUNT, amount: '0' }),
      setReserve,
    )
    expect(state).toEqual({ status: 'done', message: 'Dinero liberado.' })
    expect(reserve).toHaveBeenCalledWith(expect.objectContaining({ accountId: ACCOUNT, amount: clp(0n) }))
  })

  it('un importe negativo o una sesión sin planificación no guardan', async () => {
    const reserve = vi.fn(async () => fail('unavailable'))
    const fields = form({ goalId: GOAL, accountId: ACCOUNT, amount: '-5' })
    expect((await submit(app({ setReserve: reserve }), fields, setReserve)).status).toBe('error')
    expect((await submit({} as SaldoSession, fields, setReserve)).status).toBe('error')
    expect(reserve).not.toHaveBeenCalled()
  })
})
