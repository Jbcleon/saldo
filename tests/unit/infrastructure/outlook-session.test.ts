import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { outlookEnabled, outlookRuntime } from '@/infrastructure/ingestion/mail/runtime'
import { verifiedMailSession } from '@/infrastructure/ingestion/mail/session'

const subject = '00000000-0000-4000-8000-000000000001',
  session = '00000000-0000-4000-8000-000000000002'
const now = Date.parse('2026-12-01T00:00:00Z'),
  exp = Math.floor(now / 1000) + 3600
function client(
  claims: object = { sub: subject, session_id: session, aal: 'aal2', exp },
  error: object | null = null,
  confirmed = true,
) {
  return {
    auth: {
      getUser: async () => ({
        data: { user: { id: subject, email_confirmed_at: confirmed ? '2026-01-01' : null } },
        error: null,
      }),
      getClaims: async () => ({ data: { claims }, error }),
    },
  } as unknown as SupabaseClient
}
it('usa claims verificados por Auth, con correo confirmado y segundo factor', async () => {
  expect(await verifiedMailSession(client(), now)).toEqual({ subject, session, aal: 'aal2', expiresAt: exp })
})
it.each([
  [{ sub: subject, session_id: session, aal: 'aal1', exp }, null, true],
  [{ sub: session, session_id: session, aal: 'aal2', exp }, null, true],
  [{ sub: subject, session_id: session, aal: 'aal2', exp: exp - 7200 }, null, true],
  [{ sub: subject, session_id: session, aal: 'aal2', exp }, { message: 'Invalid JWT' }, true],
  [{ sub: subject, session_id: session, aal: 'aal2', exp }, null, false],
])('rechaza identidad, firma, vencimiento o segundo factor no válidos', async (claims, error, confirmed) => {
  await expect(verifiedMailSession(client(claims, error, confirmed), now)).rejects.toThrow('No fue posible autorizar')
})
const database = new URL(
  'postgresql://saldo_mail_web.syntheticpersonal@aws-0-us-east-2.pooler.supabase.com:5432/postgres',
)
database.password = 'synthetic-password'
const env = {
  SALDO_DATA_MODE: 'private',
  SALDO_SUPABASE_URL: 'https://syntheticpersonal.supabase.co',
  SALDO_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic',
  SALDO_APP_ORIGIN: 'https://personal.example.test',
  SALDO_DEPLOYMENT_KIND: 'production',
  SALDO_PRODUCTION_AUTHORIZATION: 'approved',
  SALDO_PREVIEW_SUPABASE_URL: 'https://syntheticpreview.supabase.co',
  SALDO_PREVIEW_APP_ORIGIN: 'https://preview.example.test',
  SALDO_OUTLOOK_CONNECTION: 'enabled',
  SALDO_OUTLOOK_CLIENT_ID: subject,
  SALDO_OUTLOOK_CLIENT_SECRET: 'synthetic-client-value',
  SALDO_OUTLOOK_DATABASE_URL: database.href,
  SALDO_OUTLOOK_DATABASE_CA: '-----BEGIN CERTIFICATE-----synthetic',
}
describe('configuración cerrada y separada', () => {
  it('está apagada por defecto y deriva el retorno del origen canónico', () => {
    expect(outlookEnabled({})).toBe(false)
    expect(outlookRuntime(env).authorization.callback).toBe('https://personal.example.test/fuentes/outlook/retorno')
  })
  it.each([
    { SALDO_OUTLOOK_CONNECTION: undefined },
    { SALDO_DEPLOYMENT_KIND: 'candidate' },
    { SALDO_PRODUCTION_AUTHORIZATION: undefined },
    { SALDO_OUTLOOK_DATABASE_CA: '' },
    {
      SALDO_OUTLOOK_DATABASE_URL: env.SALDO_OUTLOOK_DATABASE_URL.replace(
        'saldo_mail_web.syntheticpersonal',
        'postgres.syntheticpersonal',
      ),
    },
    { SALDO_OUTLOOK_DATABASE_URL: env.SALDO_OUTLOOK_DATABASE_URL.replace('syntheticpersonal:', 'syntheticpreview:') },
    { SALDO_OUTLOOK_DATABASE_URL: `${env.SALDO_OUTLOOK_DATABASE_URL}?sslmode=disable` },
    {
      SALDO_OUTLOOK_DATABASE_URL: env.SALDO_OUTLOOK_DATABASE_URL.replace(
        'pooler.supabase.com',
        'attacker.example.test',
      ),
    },
  ])('rechaza activación incompleta, rol amplio, otro entorno o TLS alterado', (change) => {
    expect(() => outlookRuntime({ ...env, ...change })).toThrow()
  })
})
