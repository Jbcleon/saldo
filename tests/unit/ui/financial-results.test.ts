import './dialog-presentation'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MonthFlow } from '@/components/overview/month-flow'
import { isKnownZero, Measured } from '@/components/ui/money'
import { QuoteNote } from '@/components/ui/quote-note'
import { AggregateMoneySchema, type AppliedQuote, type MeasuredAggregateMoney, money, type Overview } from '@/contracts'

const known = (minor: bigint): MeasuredAggregateMoney => ({ state: 'known', value: money('CLP', minor) })
const unknown: MeasuredAggregateMoney = { state: 'unknown', reasons: ['opening_unknown'] }
const month: Overview['month'] = {
  from: '2026-12-01',
  to: '2026-12-13',
  income: known(100n),
  expense: known(50n),
  result: known(50n),
  fxRealized: known(0n),
  ufRealized: known(0n),
  ufRounding: known(0n),
}

const render = (element: Parameters<typeof renderToStaticMarkup>[0]) =>
  renderToStaticMarkup(element).replaceAll('<wbr/>', '').replace(/\s/g, ' ')

describe('cobertura y resultados de los contratos financieros v2', () => {
  it('permite saltos entre miles sin cambiar ningún dígito del agregado máximo', () => {
    const value = AggregateMoneySchema.parse({ unit: 'CLP', scale: 0, minor: '9'.repeat(78) })
    const html = renderToStaticMarkup(createElement(Measured, { value: { state: 'known', value } }))
    expect(html).toContain('<wbr/>')
    expect(html.replaceAll('<wbr/>', '')).toContain(`$${Array(26).fill('999').join('.')}`)
    expect(html).not.toContain('whitespace-nowrap')
  })

  it('conserva visibles los resultados desconocidos, incluidos UF y redondeo', () => {
    const html = render(
      createElement(MonthFlow, { month: { ...month, fxRealized: unknown, ufRealized: unknown, ufRounding: unknown } }),
    )
    expect(html).toContain('Diferencia de cambio realizada')
    expect(html).toContain('Reajuste UF realizado')
    expect(html).toContain('Redondeo de pagos en UF')
    expect(html.match(/Sin dato/g)).toHaveLength(3)
    expect(html).toContain('falta un saldo inicial')
    expect(html).not.toMatch(/\$0(?!\d)/)
    expect(isKnownZero(unknown)).toBe(false)
    expect(isKnownZero(known(0n))).toBe(true)
  })

  it('muestra reajuste UF y redondeo con su signo y sin sumarlos al gasto ordinario', () => {
    const html = render(
      createElement(MonthFlow, { month: { ...month, ufRealized: known(-1_250n), ufRounding: known(2n) } }),
    )
    expect(html).toContain('Reajuste UF realizado')
    expect(html).toContain('Redondeo de pagos en UF')
    expect(html).toContain('−$1.250')
    expect(html).toContain('$2')
    expect(html).toContain('$50')
  })

  it('conserva el motivo, fecha y fuente de la cotización de referencia en la presentación', () => {
    const applied: AppliedQuote = {
      role: 'reference',
      quote: {
        base: 'USD',
        quote: 'CLP',
        rate: '950',
        date: '2026-12-11',
        source: 'official',
        provider: 'bcch_fx',
        reference: 'Publicación sintética',
      },
    }
    const html = render(
      createElement(
        Fragment,
        null,
        createElement(Measured, {
          value: { state: 'estimated', value: money('CLP', 50n), reasons: ['reference_quote'] },
        }),
        createElement(QuoteNote, { applied }),
      ),
    )
    expect(html).toContain('Estimado: se usa una cotización de referencia anterior')
    expect(html).toContain('Cotización de referencia del 11 de diciembre de 2026')
    expect(html).toContain('Banco Central de Chile, Publicación sintética')
    expect(html).toContain('1 USD = 950 CLP')
  })

  it('presenta un agregado superior a Money sin perder unidades al formatearlo', () => {
    const value: MeasuredAggregateMoney = {
      state: 'known',
      value: { unit: 'CLP', scale: 0, minor: '90071992547409930000' },
    }
    expect(render(createElement(Measured, { value }))).toContain('$90.071.992.547.409.930.000')
  })
})
