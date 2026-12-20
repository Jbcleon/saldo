import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import StartPage from '@/app/comenzar/page'
import { Shell } from '@/components/shell/shell'

const mock = vi.hoisted(() => ({ level: vi.fn(), rpc: vi.fn(), path: '/entrar' }))
vi.mock('next/navigation', () => ({
  usePathname: () => mock.path,
  redirect: (target: string) => {
    throw new Error(`redirect:${target}`)
  },
  notFound: () => {
    throw new Error('not-found')
  },
}))
vi.mock('@/infrastructure/runtime', () => ({ runtimeOf: () => ({ mode: 'private' }) }))
vi.mock('@/app/_auth/server', () => ({
  authOnlyClient: async () => ({
    rpc: mock.rpc,
    auth: { mfa: { getAuthenticatorAssuranceLevel: mock.level } },
  }),
}))
vi.mock('@/app/comenzar/actions', () => ({ initializeSpace: vi.fn() }))
vi.mock('@/components/forms/action-form', () => ({
  ActionForm: ({ children, submitLabel }: { children: ReactNode; submitLabel: string }) =>
    createElement('form', null, children, createElement('button', { type: 'submit' }, submitLabel)),
}))
beforeEach(() => {
  vi.clearAllMocks()
  mock.rpc.mockResolvedValue({ data: { state: 'uninitialized' }, error: null })
  mock.level.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal1' }, error: null })
})
describe('alta guiada antes del espacio financiero', () => {
  it('pide configurar el autenticador propio antes de mostrar el formulario de creación', async () => {
    const html = renderToStaticMarkup(await StartPage())
    expect(html).toContain('Configurar mi autenticador')
    expect(html).not.toContain('Crear mi espacio vacío')
  })
  it('redirige al desafío antes de consultar el espacio si existe un segundo factor pendiente', async () => {
    mock.level.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null })
    await expect(StartPage()).rejects.toThrow('redirect:/verificar')
    expect(mock.rpc).not.toHaveBeenCalled()
  })
  it('presenta la creación de espacio vacío tras verificar el autenticador', async () => {
    mock.level.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null })
    const html = renderToStaticMarkup(await StartPage())
    expect(html).toContain('Crear mi espacio vacío')
    expect(html).toContain('Tu autenticador ya está verificado')
  })
  it.each(['/entrar', '/verificar', '/seguridad', '/comenzar'])('no presenta navegación financiera en %s', (path) => {
    mock.path = path
    const html = renderToStaticMarkup(Shell({ privateSpace: true, space: 'Prueba', children: 'Acceso' }))
    expect(html).not.toContain('aria-label="Principal"')
    expect(html).toContain('Acceso')
  })
})
