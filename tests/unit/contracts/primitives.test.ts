import { describe, expect, it } from 'vitest'
import {
  CalendarDateSchema,
  FxQuoteSchema,
  InstantSchema,
  RecordOperationSchema,
  ReverseEntryRequestSchema,
} from '@/contracts'
import { entryId, quote, single } from '../../cases/operations'

describe('fecha civil', () => {
  it.each(['0001-01-01', '2024-02-29', '9999-12-31'])('acepta %s', (date) => {
    expect(CalendarDateSchema.parse(date)).toBe(date)
  })

  it.each([
    '0000-01-01',
    '0000-02-29',
    '0000-12-31',
    '2023-02-29',
    '2026-13-01',
    '2026-1-1',
    '10000-01-01',
    '2026-01-15T00:00:00Z',
  ])('rechaza %s', (date) => {
    expect(CalendarDateSchema.safeParse(date).success).toBe(false)
  })

  it('el año 0000 no entra por ningún comando', () => {
    const operation = single('expense', 'bank', 1n)
    const reversal = { idempotency: operation.idempotency, entryId: entryId(1), reason: 'Corrección sintética' }
    const year = (n: string) => [
      RecordOperationSchema.safeParse({ ...operation, occurredOn: `${n}-01-15` }),
      RecordOperationSchema.safeParse({ ...operation, postedOn: `${n}-01-15` }),
      FxQuoteSchema.safeParse({ ...quote('USD', '900'), date: `${n}-01-15` }),
      ReverseEntryRequestSchema.safeParse({ ...reversal, reversedOn: `${n}-01-15` }),
    ]
    expect(year('2026').map((r) => r.success)).toEqual([true, true, true, true])
    expect(year('0000').map((r) => r.success)).toEqual([false, false, false, false])
  })
})

describe('instante UTC', () => {
  it.each(['0001-01-01T00:00:00Z', '2026-01-15T12:30:00.123Z'])('acepta %s', (instant) => {
    expect(InstantSchema.parse(instant)).toBe(instant)
  })

  it.each(['0000-01-01T00:00:00Z', '0000-12-31T23:59:59.999Z', '2026-01-15T00:00:00-03:00', '2026-01-15'])(
    'rechaza %s',
    (instant) => {
      expect(InstantSchema.safeParse(instant).success).toBe(false)
    },
  )
})
