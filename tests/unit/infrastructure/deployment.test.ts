import { describe, expect, it } from 'vitest'
import { deploymentOf } from '@/infrastructure/deployment'

const config = {
  SALDO_DATA_MODE: 'private',
  SALDO_SUPABASE_URL: 'https://productionfixture.supabase.co',
  SALDO_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
  SALDO_APP_ORIGIN: 'https://personal.example.test',
  SALDO_PREVIEW_SUPABASE_URL: 'https://previewfixture.supabase.co',
  SALDO_PREVIEW_APP_ORIGIN: 'https://preview.example.test',
}
describe('separación y activación de producción', () => {
  it('conserva advertencias y deshabilita nuevas rutas por defecto', () =>
    expect(deploymentOf({})).toEqual({ kind: 'synthetic', accountLifecycle: false, publicRegistration: false }))
  it('prepara invitaciones sin habilitar registro público', () =>
    expect(deploymentOf({ ...config, SALDO_DEPLOYMENT_KIND: 'candidate', SALDO_ACCOUNT_LIFECYCLE: 'invite' })).toEqual({
      kind: 'candidate',
      accountLifecycle: true,
      publicRegistration: false,
    }))
  it('rechaza registro público incluso con producción autorizada', () =>
    expect(() =>
      deploymentOf({
        ...config,
        SALDO_DEPLOYMENT_KIND: 'production',
        SALDO_PRODUCTION_AUTHORIZATION: 'approved',
        SALDO_ACCOUNT_LIFECYCLE: 'public',
      }),
    ).toThrow('Registro público'))
  it.each([
    { SALDO_SUPABASE_URL: config.SALDO_PREVIEW_SUPABASE_URL },
    { SALDO_APP_ORIGIN: config.SALDO_PREVIEW_APP_ORIGIN },
    { SALDO_PREVIEW_APP_ORIGIN: undefined },
    { SALDO_PREVIEW_SUPABASE_URL: 'http://previewfixture.supabase.co' },
    { SALDO_DATA_MODE: 'demo' },
  ])('rechaza reuso o separación incompleta', (override) =>
    expect(() => deploymentOf({ ...config, ...override, SALDO_DEPLOYMENT_KIND: 'candidate' })).toThrow('separados'),
  )
  it('requiere autorización explícita para retirar las advertencias de pruebas', () => {
    expect(() => deploymentOf({ ...config, SALDO_DEPLOYMENT_KIND: 'production' })).toThrow('autorización')
    expect(
      deploymentOf({ ...config, SALDO_DEPLOYMENT_KIND: 'production', SALDO_PRODUCTION_AUTHORIZATION: 'approved' }).kind,
    ).toBe('production')
  })
})

it('abrir el registro requiere aprobación y captcha aunque la interfaz esté preparada', () => {
  expect(() =>
    deploymentOf({ ...config, SALDO_PUBLIC_REGISTRATION: 'enabled', SALDO_ACCOUNT_LIFECYCLE: 'invite' }),
  ).toThrow('autorización')
  expect(
    deploymentOf({
      ...config,
      SALDO_PUBLIC_REGISTRATION: 'enabled',
      SALDO_ACCOUNT_LIFECYCLE: 'invite',
      SALDO_PUBLIC_REGISTRATION_AUTHORIZATION: 'approved',
      SALDO_AUTH_CAPTCHA_SITE_KEY: 'synthetic-site-key',
    }).publicRegistration,
  ).toBe(true)
})
