import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRIVATE_CACHE_CONTROL } from '@/infrastructure/supabase/client'
import { proxy } from '@/proxy'

const auth = vi.hoisted(() => ({ getUser: vi.fn(), clients: [] as unknown[], refresh: false, assurance: vi.fn() }))
vi.mock('@/infrastructure/supabase/client', async (original) => {
  const actual = await original<typeof import('@/infrastructure/supabase/client')>()
  return {
    ...actual,
    createPrivateClient: (
      _runtime: unknown,
      cookies: { setAll: (changes: unknown[], headers: Record<string, string>) => void },
    ) => {
      const client = {
        auth: {
          mfa: { getAuthenticatorAssuranceLevel: () => auth.assurance() },
          getUser: async () => {
            if (auth.refresh)
              cookies.setAll(
                [
                  {
                    name: '__Host-saldo-session',
                    value: 'refreshed',
                    options: { httpOnly: true, secure: true, sameSite: 'lax', path: '/' },
                  },
                ],
                { 'Cache-Control': PRIVATE_CACHE_CONTROL },
              )
            return auth.getUser()
          },
        },
      }
      auth.clients.push(client)
      return client
    },
  }
})

beforeEach(() => {
  vi.stubEnv('SALDO_DATA_MODE', 'private')
  vi.stubEnv('SALDO_SUPABASE_URL', 'https://syntheticproject.supabase.co')
  vi.stubEnv('SALDO_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_synthetic')
  vi.stubEnv('SALDO_APP_ORIGIN', 'https://saldo.example.test')
  auth.getUser.mockReset().mockResolvedValue({ data: { user: null }, error: null })
  auth.assurance.mockReset().mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal1' }, error: null })
  auth.clients.length = 0
  auth.refresh = false
})
afterEach(() => vi.unstubAllEnvs())
const request = (path: string) => new NextRequest(`https://saldo.example.test${path}`)

describe('acceso privado y aislamiento de solicitudes', () => {
  it.each(['/', '/cuentas', '/automatizacion', '/cuentas/falso.svg', '/_next/image-financiera'])(
    'no entrega %s sin usuario validado',
    async (path) => {
      const response = await proxy(request(path))
      expect(response.status).toBe(303)
      expect(response.headers.get('location')).toBe('https://saldo.example.test/entrar')
      expect(response.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL)
      expect(auth.getUser).toHaveBeenCalledOnce()
    },
  )
  it.each(['/entrar', '/manifest.webmanifest', '/icon.svg'])(
    'permite recurso público %s sin llamar a Auth',
    async (path) => {
      expect((await proxy(request(path))).status).toBe(200)
      expect(auth.getUser).not.toHaveBeenCalled()
    },
  )
  it('no acepta un usuario cuando Auth informa error', async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: 'synthetic' } }, error: { message: 'invalid' } })
    expect((await proxy(request('/'))).status).toBe(303)
  })
  it('propaga el refresco al renderizado actual y a cookies seguras sin cachear', async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: 'synthetic' } }, error: null })
    auth.refresh = true
    const previous = request('/cuentas')
    previous.cookies.set('__Host-saldo-session', 'old')
    const response = await proxy(previous)
    expect(response.status).toBe(200)
    expect(response.headers.get('x-middleware-request-cookie')).toContain('__Host-saldo-session=refreshed')
    expect(response.headers.get('x-middleware-request-cookie')).not.toContain('=old')
    const cookie = response.cookies.get('__Host-saldo-session')
    expect(cookie).toMatchObject({ value: 'refreshed', httpOnly: true, secure: true, sameSite: 'lax', path: '/' })
    expect(response.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL)
    await proxy(request('/'))
    expect(auth.clients).toHaveLength(2)
    expect(auth.clients[0]).not.toBe(auth.clients[1])
  })
})

describe('segundo factor en el proxy', () => {
  it('redirige AAL1 a verificar sin cachear ni perder el refresco', async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: 'synthetic' } }, error: null })
    auth.assurance.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null })
    auth.refresh = true
    const response = await proxy(request('/cuentas'))
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('https://saldo.example.test/verificar')
    expect(response.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL)
    expect(response.cookies.get('__Host-saldo-session')?.httpOnly).toBe(true)
  })
  it.each(['/verificar', '/seguridad', '/comenzar'])(
    'permite completar %s con primer factor validado',
    async (path) => {
      auth.getUser.mockResolvedValue({ data: { user: { id: 'synthetic' } }, error: null })
      auth.assurance.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null })
      expect((await proxy(request(path))).status).toBe(200)
    },
  )
})

describe('retorno OAuth por POST', () => {
  it('admite solo el primer relevo sin cookies y conserva el no-store', async () => {
    const response = await proxy(
      new NextRequest('https://saldo.example.test/fuentes/outlook/retorno', { method: 'POST' }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL)
    expect(auth.getUser).not.toHaveBeenCalled()
  })
  it.each([
    ['GET', '/fuentes/outlook/retorno'],
    ['POST', '/fuentes/outlook/completar'],
    ['POST', '/fuentes/outlook/retorno/otra'],
    ['POST', '/fuentes/outlook'],
  ])('no abre %s %s sin sesión', async (method, path) => {
    const response = await proxy(new NextRequest(`https://saldo.example.test${path}`, { method }))
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('https://saldo.example.test/entrar')
  })
  it('completar el canje sigue exigiendo el segundo factor', async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: 'synthetic' } }, error: null })
    auth.assurance.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null })
    const response = await proxy(
      new NextRequest('https://saldo.example.test/fuentes/outlook/completar', { method: 'POST' }),
    )
    expect(response.headers.get('location')).toBe('https://saldo.example.test/verificar')
  })
})

describe('rutas operacionales con credencial propia', () => {
  it.each(['/api/operations/backup', '/api/operations/mail-sync'])(
    'solo pasa POST exacto %s al handler sin fingir sesión',
    async (path) => {
      const result = await proxy(new NextRequest(`https://saldo.example.test${path}`, { method: 'POST' }))
      expect(result.status).toBe(200)
      expect(result.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL)
      expect(auth.getUser).not.toHaveBeenCalled()
      expect(auth.clients).toHaveLength(0)
    },
  )
  it.each([
    ['GET', '/api/operations/backup'],
    ['PATCH', '/api/operations/mail-sync'],
    ['POST', '/api/operations/backup/otro'],
    ['POST', '/api/operations'],
  ])('no abre %s %s', async (method, path) => {
    expect((await proxy(new NextRequest(`https://saldo.example.test${path}`, { method }))).status).toBe(303)
  })
})

it('permite verificar el SHA exacto del candidato y mantiene privadas las rutas vecinas', async () => {
  vi.stubEnv('SALDO_DEPLOYMENT_KIND', 'candidate')
  vi.stubEnv('SALDO_PREVIEW_SUPABASE_URL', 'https://syntheticpreview.supabase.co')
  vi.stubEnv('SALDO_PREVIEW_APP_ORIGIN', 'https://preview.example.test')
  for (const method of ['GET', 'HEAD']) {
    const response = await proxy(new NextRequest('https://saldo.example.test/deployment.json', { method }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL)
  }
  expect(auth.clients).toHaveLength(0)
  for (const path of ['/deployment.json/otra', '/cuentas.json']) {
    expect((await proxy(request(path))).status).toBe(303)
  }
  expect((await proxy(new NextRequest('https://saldo.example.test/deployment.json', { method: 'POST' }))).status).toBe(
    303,
  )
})

describe('navegación del acceso personal antes de habilitar finanzas', () => {
  beforeEach(() => {
    vi.stubEnv('SALDO_DEPLOYMENT_KIND', 'candidate')
    vi.stubEnv('SALDO_PREVIEW_SUPABASE_URL', 'https://syntheticpreview.supabase.co')
    vi.stubEnv('SALDO_PREVIEW_APP_ORIGIN', 'https://preview.example.test')
  })

  it.each(['/', '/movimientos'])('lleva %s a la preparación cuando hay sesión', async (path) => {
    auth.getUser.mockResolvedValue({ data: { user: { id: 'synthetic' } }, error: null })
    auth.refresh = true
    const response = await proxy(request(path))
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('https://saldo.example.test/comenzar')
    expect(response.headers.get('cache-control')).toBe(PRIVATE_CACHE_CONTROL)
    expect(response.cookies.get('__Host-saldo-session')?.value).toBe('refreshed')
  })

  it('sigue exigiendo el segundo factor inscrito y bloquea envíos a finanzas', async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: 'synthetic' } }, error: null })
    auth.assurance.mockResolvedValueOnce({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null })
    expect((await proxy(request('/movimientos'))).headers.get('location')).toBe('https://saldo.example.test/verificar')
    const post = new NextRequest('https://saldo.example.test/movimientos', { method: 'POST' })
    expect((await proxy(post)).status).toBe(503)
  })
})
