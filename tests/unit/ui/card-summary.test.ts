import './dialog-presentation'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CardFigures } from '@/components/cards/card-figures'
import { CardSummarySchema, money } from '@/contracts'

const known = (n: bigint) => ({ state: 'known' as const, value: money('CLP', n) })
const base = CardSummarySchema.parse({
  accountId: '00000000-0000-4000-8000-000000000001',
  name: 'Tarjeta sintética',
  institution: null,
  status: 'open',
  terms: { effectiveFrom: '2026-12-01', creditLimit: money('CLP', 1000000n), closingDay: 20, dueDay: 5 },
  debt: known(500000n),
  available: { state: 'estimated', value: money('CLP', 500000n), reasons: ['not_tracked'] },
  statement: null,
  nextClosingOn: '2026-12-20',
  nextDueOn: '2027-01-05',
  billed: { state: 'unknown', reasons: ['not_tracked'] },
  next: known(100000n),
  future: known(0n),
  upcoming: [],
})
const render = (card = base) => renderToStaticMarkup(createElement(CardFigures, { card })).replaceAll('<wbr/>', '')
describe('jerarquía y utilización de tarjeta', () => {
  it('dibuja sólo una proporción y conserva deuda, cupo, estimación y ausencia de facturación', () => {
    const html = render()
    expect(html).toContain('width:50%')
    expect(html).toContain('$500.000')
    expect(html).toContain('Estimado')
    expect(html).toContain('Facturado por pagar')
    expect(html).toContain('Sin dato')
    expect(html).toContain('No es dinero propio.')
  })
  it('no dibuja utilización cuando falta deuda o cupo', () => {
    expect(render({ ...base, terms: null })).not.toContain('width:')
    expect(render({ ...base, debt: { state: 'unknown', reasons: ['not_tracked'] } })).not.toContain('width:')
  })
  it('limita el dibujo al cupo sin ocultar una deuda superior', () => {
    const html = render({ ...base, debt: known(1500000n) })
    expect(html).toContain('width:100%')
    expect(html).toContain('$1.500.000')
    expect(html).toContain('supera el cupo')
  })
})
