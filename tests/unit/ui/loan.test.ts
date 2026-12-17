import './dialog-presentation'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SaldoSession } from '@/application/ports'
import { type AccountSummary, fail, LoanScheduleSchema, money, ok } from '@/contracts'
import { payLoanInstallment, setLoanSchedule, submit } from '../../../src/app/_forms/submit'
import { debtByYear, Loan } from '../../../src/app/tarjetas/credito/[id]/view'

const ACCOUNT = '00000000-0000-4000-8001-000000000001'
const SOURCE = '00000000-0000-4000-8001-000000000002'
const clp = (minor: bigint) => money('CLP', minor)
const account = {
  id: ACCOUNT,
  name: 'Crédito sintético',
  unit: 'CLP',
  productKind: 'consumer_loan',
  status: 'open',
  balance: { state: 'known', value: clp(300_000n) },
} as AccountSummary
const breakdown = { principal: clp(100_000n), interest: clp(8_000n), fees: clp(0n), insurance: clp(2_000n) }
const schedule = LoanScheduleSchema.parse({
  accountId: ACCOUNT,
  asOf: '2026-12-01',
  source: 'manual',
  installments: [
    { number: 1, dueOn: '2026-12-05', total: clp(110_000n), breakdown },
    { number: 2, dueOn: '2027-01-05', total: clp(110_000n), breakdown },
  ],
  settled: [],
})

const form = (installments: string) => {
  const data = new FormData()
  for (const [name, value] of Object.entries({
    reference: 'r1',
    accountId: ACCOUNT,
    asOf: '2026-12-01',
    installments,
  }))
    data.set(name, value)
  return data
}

describe('créditos', () => {
  it('proyecta la deuda por año solo con desglose completo', () => {
    expect(debtByYear(account, schedule.installments)).toEqual([
      ['2026', clp(200_000n)],
      ['2027', clp(100_000n)],
    ])
    const partial = schedule.installments.map((item) => ({ ...item, breakdown: null }))
    expect(debtByYear(account, partial)).toBeNull()
  })

  it('muestra el desglose de consulta y marca lo vencido como pendiente de confirmar', () => {
    const html = renderToStaticMarkup(
      createElement(Loan, { account, schedule, summary: null, sources: [], payments: [], today: '2026-12-14' }),
    ).replaceAll('<wbr/>', '')
    expect(html).toContain('Pendiente de confirmar')
    expect(html).toContain('Seguro')
    expect(html).toContain('2;2027-01-05;110000;100000;8000;0;2000')
  })

  it('propone una cuenta en la moneda del crédito y su importe, aunque otra venga primero', () => {
    const sources = [
      { ...account, id: 'usd', name: 'Dólares', unit: 'USD', productKind: 'checking' },
      { ...account, id: 'clp', name: 'Pesos', productKind: 'checking' },
    ] as AccountSummary[]
    const html = renderToStaticMarkup(
      createElement(Loan, { account, schedule, summary: null, sources, payments: [], today: '2026-12-14' }),
    )
    expect(html.indexOf('Pesos (CLP)')).toBeLessThan(html.indexOf('Dólares (USD)'))
    expect(html).toContain('value="110000"')
  })

  it('lee una cuota por línea y rechaza un desglose a medias', async () => {
    const save = vi.fn(async () => ok({ outcome: 'created' as const, accountId: ACCOUNT }))
    const app = {
      planning: { setLoanSchedule: save },
      reader: { accounts: async () => ok([account]) },
    } as unknown as SaldoSession
    expect((await submit(app, form('1;2027-01-05;110.000'), setLoanSchedule)).status).toBe('done')
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        installments: [{ number: 1, dueOn: '2027-01-05', total: clp(110_000n), breakdown: null }],
      }),
    )
    const bad = await submit(app, form('1;2027-01-05;110.000;100.000'), setLoanSchedule)
    expect(bad).toEqual({ status: 'error', message: 'Revisa la línea 1 del calendario.' })
  })
})

describe('pago de una cuota que ya estaba pagada', () => {
  it('lo dice y no registra un segundo pago', async () => {
    const post = vi.fn()
    const basis = { loans: [{ ...schedule, settled: [{ number: 1, entryIds: [ACCOUNT] }] }] }
    const app = {
      planning: { basis: async () => ok(basis), settleLoanInstallment: vi.fn() },
      reader: {
        accounts: async () => ok([account, { ...account, id: SOURCE, productKind: 'checking' }]),
        quoteBasis: async () => ok({ bookUnit: 'CLP', officialQuotes: [] }),
        operationBasis: async () => fail('invalid_input'),
        recorded: async () => ok(null),
      },
      ledger: { post },
    } as unknown as SaldoSession
    const data = new FormData()
    for (const [name, value] of Object.entries({
      reference: 'r1',
      accountId: ACCOUNT,
      number: '1',
      fromAccountId: SOURCE,
      paid: '110.000',
      occurredOn: '2026-12-10',
    }))
      data.set(name, value)
    const state = await submit(app, data, payLoanInstallment)
    expect(state).toEqual({ status: 'error', message: 'Esa cuota ya estaba pagada. No se registró un segundo pago.' })
    expect(post).not.toHaveBeenCalled()
  })
})
