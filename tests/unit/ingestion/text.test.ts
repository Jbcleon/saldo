import { describe, expect, it } from 'vitest'
import { toRecords } from '@/domain/ingestion/records'
import { maskNumbers, toLabel } from '@/domain/ingestion/text'
import { lastDigits } from '@/infrastructure/ingestion/rows'
import { idOf } from '../domain/support'
import { clp } from './support'

const LONE = /\p{Cs}/u

describe('descripciones', () => {
  it('oculta cuentas, tarjetas y RUT completos, de cualquier largo', () => {
    expect(maskNumbers('CTA 12345678')).toBe('CTA ****5678')
    expect(maskNumbers('CTA 1234567890')).toBe('CTA ****7890')
    expect(maskNumbers('12345678901234567890123')).toBe('****0123')
    expect(maskNumbers('TARJETA 1234 5678 9012 de 3')).toBe('TARJETA ****9012 de 3')
    expect(maskNumbers('CTA 10-01-2026-12345')).toBe('CTA ****2345')
    expect(maskNumbers('RUT 1.234.567-K')).toBe('RUT ****4567')
  })

  it('no toca fechas, importes ni números de operación cortos', () => {
    for (const text of ['Pago 10-01-2026 1230', 'Monto 12.345.678', 'Local 1234567'])
      expect(maskNumbers(text)).toBe(text)
  })

  it('al cortar nunca deja medio carácter, tampoco en la clave', () => {
    for (let before = 70; before <= 121; before++) {
      const description = toLabel(`${'a'.repeat(before)}😀 final`)
      expect(description).not.toMatch(LONE)
      const movement = {
        ...{ externalId: null, occurredOn: '2026-01-10', postedOn: '2026-01-10', direction: 'out', amount: clp(1) },
        ...{ original: null, description, nature: 'other', installment: null, locator: 'Fila 1' },
      } as const
      const account = { ref: null, unit: 'CLP', products: ['checking'] } as const
      const section = { account, period: null, opening: null, closing: null, statement: null, movements: [movement] }
      const [records] = toRecords([{ section: section as never, accountId: idOf('bank') }], null)
      expect(records?.records[0]?.key).not.toMatch(LONE)
    }
  })
})

it('una cuenta sin dígitos queda sin identificar', () => {
  expect([lastDigits(''), lastDigits('sin número'), lastDigits('12'), lastDigits('0012340099')]).toEqual([
    ...[null, null, '**12', '0099'],
  ])
})
