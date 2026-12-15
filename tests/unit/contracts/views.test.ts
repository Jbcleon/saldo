import { describe, expect, it } from 'vitest'
import { AccountSummarySchema, type MeasuredMoney, MovementSchema, money, OverviewSchema } from '@/contracts'
import { quote } from '../../cases/operations'

const friday = {
  ...quote('USD', '910'),
  date: '2026-01-16',
  source: 'official' as const,
  provider: 'bcch_fx' as const,
  reference: 'Dólar observado sintético',
}
const value = money('CLP', 91_000n)
const known: MeasuredMoney = { state: 'known', value }
const estimated: MeasuredMoney = { state: 'estimated', value, reasons: ['reference_quote'] }
const reference = { quote: friday, role: 'reference' as const }
const current = { quote: friday, role: 'current' as const }

describe('las vistas no pierden la fecha de una cotización de referencia', () => {
  const account = (baseBalance: MeasuredMoney, baseQuote: unknown) =>
    AccountSummarySchema.safeParse({
      id: '00000000-0000-4000-8000-000000000004',
      name: 'Cuenta sintética',
      institution: null,
      productKind: 'checking',
      unit: 'USD',
      balance: { state: 'known', value: money('USD', 10_000n) },
      baseBalance,
      baseQuote,
      status: 'open',
      lastPostedOn: null,
    }).success

  it('cuenta: el motivo y la cotización van juntos', () => {
    expect(account(estimated, reference)).toBe(true)
    expect(account(known, current)).toBe(true)
    expect(account(known, null)).toBe(true)
    expect(account(estimated, null)).toBe(false)
    expect(account(estimated, current)).toBe(false)
    expect(account(known, reference)).toBe(false)
  })

  const overview = (netWorth: MeasuredMoney, quotes: unknown[]) =>
    OverviewSchema.safeParse({
      generatedAt: '2026-01-18T12:00:00Z',
      today: '2026-01-18',
      baseUnit: 'CLP',
      liquid: known,
      reserved: known,
      committed: known,
      free: known,
      netWorth,
      assets: known,
      liabilities: known,
      fxUnrealized: known,
      ufUnrealized: known,
      quotes,
      valuations: [],
      month: {
        from: '2026-01-01',
        to: '2026-01-31',
        income: known,
        expense: known,
        result: known,
        fxRealized: known,
        ufRealized: known,
        ufRounding: known,
      },
      reviewCount: 0,
    }).success

  it('resumen: un total con referencia la incluye, y hay una por unidad', () => {
    expect(overview(estimated, [reference])).toBe(true)
    expect(overview(known, [])).toBe(true)
    expect(overview(estimated, [])).toBe(false)
    expect(overview(estimated, [current])).toBe(false)
    expect(overview(estimated, [reference, reference])).toBe(false)
  })

  it('movimiento: lleva las cotizaciones de su asiento', () => {
    const movement = {
      id: '00000000-0000-4000-9000-000000000001',
      entryId: '00000000-0000-4000-9000-000000000001',
      kind: 'expense',
      status: 'confirmed',
      origin: 'imported',
      occurredOn: '2026-01-18',
      postedOn: '2026-01-19',
      description: 'Caso sintético',
      accountId: '00000000-0000-4000-8000-000000000004',
      accountName: 'Cuenta sintética',
      counterAccountName: null,
      category: null,
      amount: money('USD', -10_000n),
    }
    expect(MovementSchema.parse({ ...movement, quotes: [reference] }).quotes).toEqual([reference])
    expect(MovementSchema.safeParse(movement).success).toBe(false)
  })
})
