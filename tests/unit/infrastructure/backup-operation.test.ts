import { describe, expect, it, vi } from 'vitest'
import { externalBackupMonitor } from '@/infrastructure/backup/monitor'
import { refreshBackupAuthorization } from '@/infrastructure/backup/refresh'

const authorization = { clientId: '00000000-0000-4000-8000-000000000001', refreshToken: 'synthetic-refresh' }
describe('operación de respaldos', () => {
  it('no envía datos ni credenciales al monitor externo y no sigue redirecciones', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok'))
    await externalBackupMonitor('https://hc-ping.com/00000000-0000-4000-8000-000000000001', send)('failure')
    expect(send).toHaveBeenCalledWith(
      'https://hc-ping.com/00000000-0000-4000-8000-000000000001/fail',
      expect.objectContaining({ body: '', redirect: 'error', credentials: 'omit' }),
    )
  })
  it.each([
    'http://hc-ping.com/00000000-0000-4000-8000-000000000001',
    'https://hc-ping.com.attacker.test/00000000-0000-4000-8000-000000000001',
    'https://hc-ping.com/00000000-0000-4000-8000-000000000001?data=private',
  ])('rechaza el destino de monitor no permitido', (url) => expect(() => externalBackupMonitor(url)).toThrow())
  it('conserva el refresh rotado antes de entregar acceso al almacenamiento', async () => {
    const persist = vi.fn().mockResolvedValue(undefined)
    const send = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        access_token: 'synthetic-access',
        refresh_token: 'synthetic-rotated',
        scope: 'Files.ReadWrite.AppFolder',
        token_type: 'Bearer',
        expires_in: 3600,
      }),
    )
    expect(await refreshBackupAuthorization(authorization, persist, send)).toBe('synthetic-access')
    expect(persist).toHaveBeenCalledWith('synthetic-rotated')
  })
  it('no entrega acceso cuando falla la persistencia de la rotación', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        access_token: 'synthetic-access',
        refresh_token: 'synthetic-rotated',
        scope: 'Files.ReadWrite.AppFolder',
        token_type: 'Bearer',
        expires_in: 3600,
      }),
    )
    await expect(
      refreshBackupAuthorization(
        authorization,
        async () => {
          throw new Error('unavailable')
        },
        send,
      ),
    ).rejects.toThrow()
  })
  it('rechaza permisos adicionales de correo', async () => {
    const persist = vi.fn()
    const send = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        access_token: 'synthetic-access',
        scope: 'Files.ReadWrite.AppFolder Mail.Read',
        token_type: 'Bearer',
        expires_in: 3600,
      }),
    )
    await expect(refreshBackupAuthorization(authorization, persist, send)).rejects.toThrow('permisos')
    expect(persist).not.toHaveBeenCalled()
  })
})
