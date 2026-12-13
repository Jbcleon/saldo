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
