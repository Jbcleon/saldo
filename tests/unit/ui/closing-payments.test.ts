import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ClosingPaymentSchema, money } from '@/contracts'
import { ClosingPayments } from '../../../src/app/tarjetas/[id]/closing-payments'

const payment = (answer: 'included' | null) =>
  ClosingPaymentSchema.parse({ entryId: '00000000-0000-4000-8003-000000000001', amount: money('CLP', 5_000n), answer })
const render = (answer: 'included' | null) =>
  renderToStaticMarkup(createElement(ClosingPayments, { payments: [payment(answer)] })).replaceAll('<wbr/>', '')

describe('pago del día del cierre', () => {
  it('pregunta mientras no hay respuesta y dice qué se supone', () => {
    const html = render(null)
    expect(html).toContain('$5.000')
    expect(html).toContain('se supone que el estado de cuenta ya lo descontaba')
  })

  it('ya respondido queda plegado y se puede cambiar', () => {
    const html = render('included')
    expect(html).toContain('cambiar respuesta')
    expect(html).not.toContain('se supone')
  })
})
