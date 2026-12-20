import { expect, it } from 'vitest'
import { mailHistoryPeriod } from '@/application/ingestion/history-period'

it('incluye todo el día civil incluso cuando Santiago adelanta el reloj a medianoche', () => {
  expect(mailHistoryPeriod('2026-09-06', '2026-09-06', new Date('2026-10-01T12:00:00Z'))).toEqual({
    from: '2026-09-06T04:00:00.000Z',
    to: '2026-09-07T03:00:00.000Z',
  })
})

it('limita el histórico de hoy al instante de solicitud y rechaza fechas futuras', () => {
  const now = new Date('2026-12-20T18:00:00Z')
  expect(mailHistoryPeriod('2026-12-20', '2026-12-20', now).to).toBe(now.toISOString())
  expect(() => mailHistoryPeriod('2026-12-20', '2026-12-21', now)).toThrow()
})
