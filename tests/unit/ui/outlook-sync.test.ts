import { afterEach, expect, it, vi } from 'vitest'
import { type OutlookProgress, outlookResult, waitForOutlook } from '@/app/fuentes/outlook/sync-progress'

const initial: OutlookProgress = { detected: '50', lastSyncedAt: null, running: false, error: null }
const revision = '2026-12-29T12:30:00.000Z'

afterEach(() => vi.useRealTimers())

it('muestra la revisión ya terminada en la primera consulta, sin esperar otro intervalo', async () => {
  vi.useFakeTimers()
  const check = vi.fn(async () => ({ ...initial, lastSyncedAt: revision }))
  await expect(waitForOutlook(initial, check, undefined)).resolves.toEqual({ state: 'complete', detected: '50' })
  expect(check).toHaveBeenCalledTimes(1)
})

it('consulta en cuatro segundos cuando Outlook está revisando el buzón', async () => {
  vi.useFakeTimers()
  const check = vi
    .fn(async () => ({ ...initial, running: true }))
    .mockResolvedValueOnce({
      ...initial,
      running: true,
    })
  check.mockResolvedValueOnce({ ...initial, running: false, lastSyncedAt: revision, detected: '51' })
  const result = waitForOutlook(initial, check, undefined)
  await vi.advanceTimersByTimeAsync(3_999)
  expect(check).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  await expect(result).resolves.toEqual({ state: 'complete', detected: '51' })
})

it('cuenta la preparación inicial dentro de la espera y conserva los avisos observados', async () => {
  vi.useFakeTimers()
  const check = vi.fn(async () => ({ ...initial, detected: '51' }))
  const result = waitForOutlook(initial, check, undefined, Date.now() - 85_000)
  await vi.advanceTimersByTimeAsync(5_000)
  await expect(result).resolves.toEqual({ state: 'waiting', detected: '51' })
  expect(check).toHaveBeenCalledTimes(1)
})

it('deja visibles los movimientos preparados aunque el buzón siga en revisión', () => {
  expect(outlookResult(1, 'La revisión de Outlook sigue en curso.')).toMatchObject({
    href: '#por-confirmar',
    message: 'Hay un movimiento nuevo por confirmar. La revisión de Outlook sigue en curso.',
  })
})
