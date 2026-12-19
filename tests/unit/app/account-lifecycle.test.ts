import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { confirmEmail } from '@/app/confirmar-correo/actions'
import { registerAccount } from '@/app/crear-cuenta/actions'
import { requestRecovery } from '@/app/recuperar/actions'
import { changePassword } from '@/app/seguridad/clave/actions'
import { recentAuthentication } from '@/infrastructure/supabase/account-policy'

const m = vi.hoisted(() => ({
  verify: vi.fn(),
  reset: vi.fn(),
  user: vi.fn(),
  level: vi.fn(),
  update: vi.fn(),
  out: vi.fn(),
  signup: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  redirect: (p: string) => {
    throw new Error(`redirect:${p}`)
  },
  notFound: () => {
    throw new Error('not-found')
  },
}))
vi.mock('@/app/_auth/action-client', () => {
  const client = {
    auth: {
      verifyOtp: m.verify,
      signUp: m.signup,
      resetPasswordForEmail: m.reset,
      getUser: m.user,
      mfa: { getAuthenticatorAssuranceLevel: m.level },
      updateUser: m.update,
      signOut: m.out,
    },
  }
  return { authActionClient: async () => client, signedActionClient: async () => client }
})
const idle = { status: 'idle' } as const
function form(values: Record<string, string>) {
  const f = new FormData()
  for (const [k, v] of Object.entries(values)) f.set(k, v)
  return f
}
beforeEach(() => {
  vi.stubEnv('SALDO_DATA_MODE', 'private')
  vi.stubEnv('SALDO_SUPABASE_URL', 'https://fixture.supabase.co')
  vi.stubEnv('SALDO_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_fixture')
  vi.stubEnv('SALDO_APP_ORIGIN', 'https://saldo.example.test')
  vi.stubEnv('SALDO_ACCOUNT_LIFECYCLE', 'invite')
  vi.clearAllMocks()
  m.user.mockResolvedValue({
    data: { user: { email_confirmed_at: '2026-01-01', last_sign_in_at: new Date().toISOString() } },
    error: null,
  })
  m.level.mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null })
  m.update.mockResolvedValue({ error: null })
  m.out.mockResolvedValue({ error: null })
})
afterEach(() => vi.unstubAllEnvs())
describe('acceso por invitación y recuperación sin retirar MFA', () => {
  it('no ejecuta Auth con códigos o propósitos fuera del contrato', async () => {
    expect(
      (await confirmEmail(idle, form({ email: 'synthetic@example.test', code: '123456', purpose: 'signup' }))).status,
    ).toBe('error')
    expect(m.verify).not.toHaveBeenCalled()
  })
  it('una invitación válida solo conduce a credenciales; no crea espacio ni omite MFA', async () => {
    m.verify.mockResolvedValue({ data: { user: { email_confirmed_at: '2026-01-01' }, session: {} }, error: null })
    await expect(
      confirmEmail(idle, form({ email: 'synthetic@example.test', code: '123456', purpose: 'invite' })),
    ).rejects.toThrow('redirect:/seguridad/clave')
    expect(m.verify).toHaveBeenCalledWith({ email: 'synthetic@example.test', token: '123456', type: 'invite' })
    expect(m.update).not.toHaveBeenCalled()
  })
  it('no revela diferencias entre recuperación aceptada y rechazada', async () => {
    m.reset.mockResolvedValueOnce({ error: null }).mockRejectedValueOnce(new Error('provider failure'))
    const f = form({ email: 'synthetic@example.test' })
    expect(await requestRecovery(idle, f)).toEqual(await requestRecovery(idle, f))
    expect(m.reset).toHaveBeenCalledWith('synthetic@example.test', {
      redirectTo: 'https://saldo.example.test/confirmar-correo?tipo=recovery',
    })
  })
  it('no modifica contraseña desde AAL1 aunque el correo esté verificado', async () => {
    m.level.mockResolvedValue({ data: { currentLevel: 'aal1' }, error: null })
    expect(
      (
        await changePassword(
          idle,
          form({ password: 'synthetic unique password', confirmation: 'synthetic unique password' }),
        )
      ).status,
    ).toBe('error')
    expect(m.update).not.toHaveBeenCalled()
  })
  it('rechaza una sesión antigua antes de modificar la contraseña', async () => {
    m.user.mockResolvedValue({
      data: { user: { email_confirmed_at: '2026-01-01', last_sign_in_at: '2020-01-01' } },
      error: null,
    })
    expect(
      (
        await changePassword(
          idle,
          form({ password: 'synthetic unique password', confirmation: 'synthetic unique password' }),
        )
      ).status,
    ).toBe('error')
    expect(m.update).not.toHaveBeenCalled()
  })
  it('actualiza solo con correo, AAL2 y sesión reciente; después revoca todas las sesiones', async () => {
    await expect(
      changePassword(idle, form({ password: 'synthetic unique password', confirmation: 'synthetic unique password' })),
    ).rejects.toThrow('redirect:/entrar')
    expect(m.update).toHaveBeenCalledOnce()
    expect(m.out).toHaveBeenCalledWith({ scope: 'global' })
  })
  it('falla cerrado mientras no se habilite el ciclo de cuentas', async () => {
    vi.stubEnv('SALDO_ACCOUNT_LIFECYCLE', undefined)
    await expect(requestRecovery(idle, form({ email: 'synthetic@example.test' }))).rejects.toThrow('not-found')
    expect(m.reset).not.toHaveBeenCalled()
  })
  it('rechaza fechas futuras o inválidas para la reautenticación', () => {
    expect(recentAuthentication('invalid', new Date())).toBe(false)
    expect(recentAuthentication('2099-01-01', new Date('2026-01-01'))).toBe(false)
  })
})

it('rechaza la acción pública directa por defecto aunque se conozca su identificador', async () => {
  expect(
    (
      await registerAccount(
        idle,
        form({
          email: 'synthetic@example.test',
          password: 'synthetic long password',
          confirmation: 'synthetic long password',
          captchaToken: 'synthetic-captcha',
        }),
      )
    ).status,
  ).toBe('error')
  expect(m.signup).not.toHaveBeenCalled()
})
it('prepara el registro futuro con CAPTCHA y confirmación sin conservar una sesión autoconfirmada', async () => {
  vi.stubEnv('SALDO_PUBLIC_REGISTRATION', 'enabled')
  vi.stubEnv('SALDO_PUBLIC_REGISTRATION_AUTHORIZATION', 'approved')
  vi.stubEnv('SALDO_AUTH_CAPTCHA_SITE_KEY', 'synthetic-site-key')
  m.signup.mockResolvedValueOnce({ data: { session: null }, error: null })
  expect(
    (
      await registerAccount(
        idle,
        form({
          email: 'synthetic@example.test',
          password: 'synthetic long password',
          confirmation: 'synthetic long password',
          captchaToken: 'synthetic-captcha',
        }),
      )
    ).status,
  ).toBe('done')
  expect(m.signup).toHaveBeenCalledWith(
    expect.objectContaining({
      options: {
        captchaToken: 'synthetic-captcha',
        emailRedirectTo: 'https://saldo.example.test/confirmar-correo?tipo=signup',
      },
    }),
  )
  m.signup.mockResolvedValueOnce({ data: { session: {} }, error: null })
  expect(
    (
      await registerAccount(
        idle,
        form({
          email: 'synthetic@example.test',
          password: 'synthetic long password',
          confirmation: 'synthetic long password',
          captchaToken: 'synthetic-captcha',
        }),
      )
    ).status,
  ).toBe('error')
  expect(m.out).toHaveBeenCalledWith({ scope: 'local' })
})
