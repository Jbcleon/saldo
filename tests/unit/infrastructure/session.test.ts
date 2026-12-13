import { afterAll, expect, it } from 'vitest'
import { closeLocalSessions, openLocalSession } from '@/infrastructure/local/session'

afterAll(closeLocalSessions)

it.each([
  'postgresql://saldo_api@db.example.com/saldo',
  'postgresql://saldo_api@127.0.0.1/saldo?host=db.example.com',
  'https://127.0.0.1/secreto',
  'secreto',
])('rechaza un destino que no está en este equipo, sin mostrarlo: %s', (url) => {
  expect(() => openLocalSession(url)).toThrow(/^SALDO_DATABASE_URL debe apuntar a un destino local$/)
})

it('con la base detenida no lanza ni entrega datos vacíos: responde `unavailable`', async () => {
  const session = openLocalSession('postgresql://saldo_api@127.0.0.1:1/saldo_local')
  const unavailable = { ok: false, error: { code: 'unavailable' } }
  expect(await session.reader.accounts()).toMatchObject(unavailable)
  expect(await session.reviews.list({ cursor: null, limit: 10 })).toMatchObject(unavailable)
  expect(await session.categories.list()).toMatchObject(unavailable)
})
