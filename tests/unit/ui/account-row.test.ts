import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AccountRow } from '@/components/accounts/account-list'
import { AccountIdSchema, AccountSummarySchema, money } from '@/contracts'

// Fin de semana: el arrastre del viernes solo vale para USD/CLP, así que un saldo en euros puede no tener valor en pesos.
const euros = AccountSummarySchema.parse({
  id: AccountIdSchema.parse('00000000-0000-4000-8001-000000000099'),
  name: 'Ahorro en euros',
  institution: 'Banco Ejemplo',
  productKind: 'savings',
  unit: 'EUR',
  balance: { state: 'known', value: money('EUR', 50_000n) },
  baseBalance: { state: 'unknown', reasons: ['fx_missing'] },
  baseQuote: null,
  status: 'open',
  lastPostedOn: null,
})

describe('cuenta en otra moneda sin cotización', () => {
  it('muestra el saldo original y dice que el valor en pesos se desconoce, nunca cero', () => {
    const html = renderToStaticMarkup(createElement(AccountRow, { account: euros })).replace(/\s/g, ' ')
    expect(html).toContain('EUR 500,00')
    expect(html).toContain('En pesos')
    expect(html).toContain('Sin dato')
    expect(html).toContain('falta un tipo de cambio')
    expect(html).not.toMatch(/\$0(?!\d)/)
    expect(html).not.toContain('Cotización de referencia')
  })
})
