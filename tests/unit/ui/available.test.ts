import './dialog-presentation'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { demoReader } from '../../../src/app/_data/demo-reader'
import { Available, type Planned } from '../../../src/components/overview/available'
import { AvailabilitySchema, money } from '../../../src/contracts'

const ACCOUNT = '00000000-0000-4000-8000-000000000001'
const known = (minor: bigint) => ({ state: 'known' as const, value: money('CLP', minor) })

const availability = AvailabilitySchema.parse({
  today: '2026-12-14',
  until: '2027-01-14',
  liquid: known(500_000n),
  reserved: known(100_000n),
  committed: { state: 'unknown', reasons: ['not_tracked'] },
  covered: known(0n),
  free: known(400_000n),
  expectedIncome: known(900_000n),
  liquidAccounts: [{ accountId: ACCOUNT, amount: known(500_000n), bookAmount: known(500_000n) }],
  liquidReserves: [],
  incomes: [],
  undated: [],
  possiblyPaid: [{ kind: 'recurrence', recurrenceId: ACCOUNT, expectedOn: '2027-01-05' }],
  payments: [
    {
      kind: 'recurrence',
      ref: { kind: 'recurrence', recurrenceId: ACCOUNT, expectedOn: '2027-01-05' },
      covered: known(0n),
      accountId: ACCOUNT,
      description: 'Arriendo sintético',
      dueOn: '2027-01-05',
      amount: known(250_000n),
      bookAmount: known(250_000n),
    },
  ],
  unconfirmed: [{ kind: 'recurrence', recurrenceId: ACCOUNT, expectedOn: '2026-12-05' }],
  overReserved: [ACCOUNT],
  unscheduled: [],
})
const planned: Planned = {
  availability,
  accountNames: new Map([[ACCOUNT, 'Cuenta sintética']]),
  goalNames: new Map(),
}

async function render(plan?: Planned) {
  const overview = await demoReader().overview()
  if (!overview.ok) throw new Error('sin resumen')
  const props = plan ? { overview: overview.value, planned: plan } : { overview: overview.value }
  return renderToStaticMarkup(createElement(Available, props)).replaceAll('<wbr/>', '')
}

describe('dinero disponible en Inicio', () => {
  it('cada cifra abre una consulta que explica su origen', async () => {
    const html = await render()
    expect(html.match(/class="figure-summary"/g)).toHaveLength(4)
    expect(html).toContain('No incluye cupos, inversiones ni bienes.')
    expect(html).not.toContain('Ingresos esperados')
  })

  it('con planificación separa los ingresos, pide confirmar y no muestra cero por lo desconocido', async () => {
    const html = await render(planned)
    expect(html).toContain('Ingresos esperados')
    expect(html).toContain('1 fecha por confirmar')
    expect(html).toContain('1 pago por vincular')
    expect(html).toContain('Arriendo sintético')
    expect(html).toContain('Reservas más que el saldo en Cuenta sintética')
    expect(html).toContain('Sin dato porque no se registra todavía.')
    expect(html).toContain('14 de enero de 2027')
  })
})
