import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  beginOutlookAuthorization,
  finishOutlookAuthorization,
  type PendingOutlookAuthorization,
  renewOutlookAuthorization,
} from '@/infrastructure/ingestion/mail/authorization'

const configuration = {
  clientId: '00000000-0000-4000-8000-000000000001',
  clientSecret: 'synthetic-server-client-secret',
  callback: 'https://saldo.example.test/fuentes/outlook/retorno',
}
const now = Date.parse('2026-12-20T12:00:00Z')
let saved: PendingOutlookAuthorization | null
const store = {
  save: vi.fn(async (pending: PendingOutlookAuthorization) => {
    saved = pending
  }),
  consume: vi.fn(async (state: string) => {
    const result = saved?.state === state ? saved : null
    if (result) saved = null
    return result
  }),
  persist: vi.fn(async () => {}),
}
const response = (scope = 'Mail.Read', refresh: string | null = 'synthetic-refresh') =>
  Response.json({
    access_token: 'synthetic-access',
    refresh_token: refresh ?? undefined,
    scope,
    token_type: 'Bearer',
    expires_in: 3600,
  })
const callback = (url: string) =>
  new URLSearchParams({ state: new URL(url).searchParams.get('state') ?? '', code: 'synthetic-code' })
beforeEach(() => {
  saved = null
  vi.clearAllMocks()
})

describe('OAuth de Outlook separado de respaldos', () => {
  it('solicita solo lectura y renovación, usa PKCE y no entrega secretos en la dirección', async () => {
    const url = new URL(await beginOutlookAuthorization(configuration, store, now))
    expect(url.origin).toBe('https://login.microsoftonline.com')
    expect(url.pathname).toBe('/consumers/oauth2/v2.0/authorize')
    expect(url.searchParams.get('scope')).toBe('https://graph.microsoft.com/Mail.Read offline_access')
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256')
        .update(saved?.verifier ?? '')
        .digest('base64url'),
    )
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('response_mode')).toBe('form_post')
    expect(url.href).not.toContain(configuration.clientSecret)
    expect(url.href).not.toContain(saved?.verifier)
  })
  it('no canjea un retorno sin state vinculado a la sesión', async () => {
    const send = vi.fn<typeof fetch>()
    await expect(
      finishOutlookAuthorization(
        configuration,
        new URLSearchParams({ code: 'synthetic-code', state: 'x'.repeat(43) }),
        store,
        send,
        now,
      ),
    ).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
    expect(store.persist).not.toHaveBeenCalled()
  })
  it('consume el retorno una sola vez y conserva tokens exclusivamente mediante el almacén del servidor', async () => {
    const query = callback(await beginOutlookAuthorization(configuration, store, now))
    const send = vi.fn<typeof fetch>().mockResolvedValue(response())
    await finishOutlookAuthorization(configuration, query, store, send, now)
    expect(store.persist).toHaveBeenCalledWith({
      accessToken: 'synthetic-access',
      refreshToken: 'synthetic-refresh',
      expiresAt: now + 3600000,
    })
    expect(send).toHaveBeenCalledWith(
      'https://login.microsoftonline.com/consumers/oauth2/v2.0/token',
      expect.objectContaining({ method: 'POST', redirect: 'error', cache: 'no-store', credentials: 'omit' }),
    )
    await expect(finishOutlookAuthorization(configuration, query, store, send, now)).rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
  })
  it.each([-1, 600001])('no canjea fuera de la ventana temporal (%i ms)', async (elapsed) => {
    const query = callback(await beginOutlookAuthorization(configuration, store, now))
    const send = vi.fn<typeof fetch>()
    await expect(finishOutlookAuthorization(configuration, query, store, send, now + elapsed)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })
  it('rechaza server_error sin propagar texto del proveedor ni solicitar tokens', async () => {
    const query = callback(await beginOutlookAuthorization(configuration, store, now))
    query.set('error', 'server_error')
    query.set('error_description', 'synthetic-sensitive-description')
    const send = vi.fn<typeof fetch>()
    await expect(finishOutlookAuthorization(configuration, query, store, send, now)).rejects.toThrow(
      'No fue posible autorizar la fuente Outlook',
    )
    expect(send).not.toHaveBeenCalled()
  })
  it.each(['Mail.Read Mail.Send', 'Mail.Read Files.ReadWrite.AppFolder', 'User.Read', 'Mail.ReadWrite'])(
    'no conserva permisos distintos del consentimiento (%s)',
    async (scope) => {
      const send = vi.fn<typeof fetch>().mockResolvedValue(response(scope))
      await expect(
        renewOutlookAuthorization(configuration, 'synthetic-old', store.persist, send, now),
      ).rejects.toThrow()
      expect(store.persist).not.toHaveBeenCalled()
    },
  )
  it('renueva con rotación persistente y conserva el refresh anterior cuando el proveedor no lo rota', async () => {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(response('Mail.Read', null))
    await renewOutlookAuthorization(configuration, 'synthetic-old', store.persist, send, now)
    expect(store.persist).toHaveBeenLastCalledWith(expect.objectContaining({ refreshToken: 'synthetic-refresh' }))
    await renewOutlookAuthorization(configuration, 'synthetic-old', store.persist, send, now)
    expect(store.persist).toHaveBeenLastCalledWith(expect.objectContaining({ refreshToken: 'synthetic-old' }))
  })
  it('falla cerrado si la persistencia no está disponible', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(response())
    await expect(
      renewOutlookAuthorization(
        configuration,
        'synthetic-old',
        async () => {
          throw new Error('unavailable')
        },
        send,
        now,
      ),
    ).rejects.toThrow()
  })
  it.each([
    'http://saldo.example.test/fuentes/outlook/retorno',
    'https://saldo.example.test/otra-ruta',
    'https://saldo.example.test/fuentes/outlook/retorno?next=other',
  ])('no acepta un retorno alternativo (%s)', async (url) => {
    await expect(beginOutlookAuthorization({ ...configuration, callback: url }, store, now)).rejects.toThrow()
    expect(store.save).not.toHaveBeenCalled()
  })
})
