import { describe, expect, it } from 'vitest'
import { LOCAL_DATABASE_URL, runtimeOf } from '@/infrastructure/runtime'

describe('modo de datos', () => {
  it('sin configuración es la demostración, aunque haya una base declarada', () => {
    expect(runtimeOf({})).toEqual({ mode: 'demo' })
    expect(runtimeOf({ SALDO_DATA_MODE: '', SALDO_DATABASE_URL: LOCAL_DATABASE_URL })).toEqual({ mode: 'demo' })
  })

  it('local usa la base de `pnpm db:local` salvo que se indique otra de este equipo', () => {
    expect(runtimeOf({ SALDO_DATA_MODE: 'local' })).toEqual({ mode: 'local', databaseUrl: LOCAL_DATABASE_URL })
    const databaseUrl = 'postgresql://saldo_api@localhost:5432/otra'
    expect(runtimeOf({ SALDO_DATA_MODE: 'local', SALDO_DATABASE_URL: databaseUrl })).toEqual({
      mode: 'local',
      databaseUrl,
    })
  })

  it.each([
    'postgresql://saldo_api@db.example.com/saldo',
    'postgresql://saldo_api@localhost.example.com/saldo',
    'postgresql://saldo_api@10.0.0.4/saldo',
    'postgresql://saldo_api@127.0.0.1/saldo?host=db.example.com',
    'https://saldo_api@127.0.0.1/saldo',
    'saldo_api@127.0.0.1',
  ])('local rechaza %s sin repetir el valor', (databaseUrl) => {
    expect(() => runtimeOf({ SALDO_DATA_MODE: 'local', SALDO_DATABASE_URL: databaseUrl })).toThrow(
      /^SALDO_DATABASE_URL debe apuntar a un destino local$/,
    )
  })

  it('un modo desconocido falla en vez de mostrar la demostración', () => {
    expect(() => runtimeOf({ SALDO_DATA_MODE: 'produccion' })).toThrow('SALDO_DATA_MODE')
  })
})

const privateConfig = {
  SALDO_DATA_MODE: 'private',
  SALDO_SUPABASE_URL: 'https://syntheticproject.supabase.co',
  SALDO_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic',
  SALDO_APP_ORIGIN: 'https://saldo.example.test',
}

const credentialed = (origin: string) => {
  const url = new URL(origin)
  url.username = 'synthetic-user'
  url.password = 'synthetic-invalid'
  return url.origin.replace('://', `://${url.username}:${url.password}@`)
}

describe('configuración del preview privado', () => {
  it('exige backend y origen explícitos, sin claves administrativas', () => {
    expect(runtimeOf(privateConfig)).toEqual({
      mode: 'private',
      supabaseUrl: privateConfig.SALDO_SUPABASE_URL,
      publishableKey: privateConfig.SALDO_SUPABASE_PUBLISHABLE_KEY,
      appOrigin: privateConfig.SALDO_APP_ORIGIN,
    })
  })
  it.each([
    { SALDO_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_synthetic' },
    { SALDO_SUPABASE_PUBLISHABLE_KEY: 'eyJsynthetic.legacy.key' },
    { SALDO_SUPABASE_URL: 'http://syntheticproject.supabase.co' },
    { SALDO_SUPABASE_URL: 'https://syntheticproject.supabase.co.attacker.test' },
    { SALDO_SUPABASE_URL: 'https://syntheticproject.supabase.co/rest' },
    { SALDO_SUPABASE_URL: credentialed(privateConfig.SALDO_SUPABASE_URL) },
    { SALDO_APP_ORIGIN: 'https://saldo.example.test/path' },
    { SALDO_APP_ORIGIN: credentialed(privateConfig.SALDO_APP_ORIGIN) },
    { SALDO_APP_ORIGIN: 'http://saldo.example.test' },
  ])('rechaza configuración inválida sin imprimir valores', (override) => {
    expect(() => runtimeOf({ ...privateConfig, ...override })).toThrow(/^Configuración incompleta o inválida/)
  })
})
