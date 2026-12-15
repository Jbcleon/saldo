import { describe, expect, it } from 'vitest'
import { syncFeed } from '@/application/ingestion/sync'
import { InstitutionIdSchema, ok } from '@/contracts'
import { INSTITUTIONS } from '@/infrastructure/ingestion/institutions'
import { type SimulatedMail, SimulatedMailbox } from '@/infrastructure/ingestion/mail/simulated'
import { expectOk, idOf } from '../domain/support'
import { MemoryStore, now } from './support'

const SENDER = ['avisos', 'bancochile.cl'].join('@')
const mail = (n: number, receivedAt = '2026-01-19T15:00:00Z', text?: string): SimulatedMail => ({
  ...{ id: `mensaje-${n}`, from: SENDER, authenticated: true, subject: 'Cargo en Cuenta', receivedAt },
  text: text ?? `compra por $${n}.000 con cargo a Cuenta ****0099 en COMERCIO ${n} el 10/01/2026 10:00`,
})
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => mail(from + i))

const setup = (messages: SimulatedMail[] = [], pageSize = 2) => {
  const store = new MemoryStore()
  const mailbox = new SimulatedMailbox(messages, pageSize)
  const sync = () =>
    syncFeed(mailbox, ({ mails }) => mails, { imports: store.imports, institutions: INSTITUTIONS }, now)
  return { store, mailbox, sync }
}

describe('sincronizar un buzón', () => {
  it('lee todas las páginas y después solo lo nuevo', async () => {
    const { sync, mailbox, store } = setup(range(1, 5))
    expect(expectOk(await sync())).toEqual({ added: 5, known: 0, ignored: 0, unreadable: 0, gap: null })
    expect(expectOk(await sync())).toMatchObject({ added: 0, known: 0 })
    mailbox.deliver(mail(6))
    expect(expectOk(await sync())).toMatchObject({ added: 1, known: 0 })
    expect(store.connections[0]?.cursor).toBe('6')
  })

  it('una falla a la mitad conserva el punto, y repetir no pierde ni duplica', async () => {
    const { sync, mailbox, store } = setup(range(1, 5))
    mailbox.failAt(1)
    expect(await sync()).toMatchObject({ error: { code: 'unavailable' } })
    expect(store.connections[0]).toMatchObject({ cursor: null, attempt: { state: 'unavailable' } })
    expect(store.records).toHaveLength(2)
    expect(expectOk(await sync())).toMatchObject({ added: 3, known: 2 })
    expect(store.records).toHaveLength(5)
  })

  it('si no se pudo guardar un mensaje, tampoco avanza', async () => {
    const { sync, store } = setup(range(1, 2))
    const { receive } = store.imports
    let calls = 0
    store.imports.receive = async (request) =>
      ++calls === 2 ? { ok: false, error: { code: 'unavailable' } } : receive(request)
    expect((await sync()).ok).toBe(false)
    expect(store.connections[0]?.cursor).toBeNull()
    expect(expectOk(await sync())).toMatchObject({ added: 1, known: 1 })
  })

  it('un permiso retirado se distingue de una caída', async () => {
    const { sync, mailbox, store } = setup(range(1, 1))
    mailbox.failAt(0, 'unauthenticated')
    await sync()
    expect(store.connections[0]?.attempt?.state).toBe('unauthorized')
  })

  it('si el proveedor olvidó la historia, relee una ventana y declara lo que pudo perder', async () => {
    const { sync, mailbox, store } = setup(range(1, 2))
    expectOk(await sync())
    mailbox.deliver(mail(3))
    mailbox.forgetHistory()
    expect(expectOk(await sync())).toMatchObject({ added: 1, known: 2, gap: null })

    mailbox.deliver(mail(4, '2025-11-30T12:00:00Z'), mail(5))
    mailbox.forgetHistory()
    const connection = store.connections[0]
    if (connection === undefined) throw new Error('sin conexión')
    connection.lastSyncedAt = '2025-11-01T15:00:00Z'
    expect(expectOk(await sync())).toMatchObject({ added: 1, gap: { from: '2025-11-01', to: '2025-12-21' } })
    expect(store.connections[0]?.gaps).toHaveLength(1)
  })

  it('cuenta lo ignorado y lo que no pudo leer, y sigue con lo demás', async () => {
    const personal = { ...mail(1), from: 'persona@example.com', subject: 'Cargo en Cuenta' }
    const { sync, store } = setup([personal, mail(2, undefined, 'El aviso cambió de forma'), mail(3)])
    expect(expectOk(await sync())).toMatchObject({ added: 1, ignored: 1, unreadable: 1 })
    // De un mensaje personal no queda nada, tampoco su asunto.
    expect(JSON.stringify(store.batches)).not.toContain('persona')
  })

  it('dos compras idénticas en dos avisos son dos registros', async () => {
    const { sync } = setup([mail(1), { ...mail(1), id: 'otro' }])
    expect(expectOk(await sync())).toMatchObject({ added: 2, known: 0 })
  })

  it('una tarjeta con los mismos últimos dígitos no recibe los movimientos de la cuenta, ni detiene la lectura', async () => {
    const { sync, store } = setup(range(1, 1))
    const link = { institutionId: InstitutionIdSchema.parse('banco-de-chile'), ref: '0099', unit: 'CLP' } as const
    expect(await store.imports.linkAccount({ ...link, accountId: idOf('card') })).toMatchObject({
      value: { updated: 0 },
    })
    expect(expectOk(await sync())).toMatchObject({ added: 1 })
    expect(store.records[0]?.accountId).toBeNull()
  })

  it('otra sincronización en curso no lee nada', async () => {
    const { sync, store, mailbox } = setup(range(1, 1))
    expectOk(await store.imports.startSync({ connection: mailbox.connection }))
    expect(await sync()).toMatchObject({ error: { code: 'sync_in_progress' } })
  })

  it('un proveedor que nunca termina se corta sin avanzar', async () => {
    const { store } = setup()
    const endless = {
      connection: { channel: 'api' as const, provider: 'sin-fin' },
      read: async () => ok({ state: 'page' as const, items: [], nextPage: 'otra', cursor: '1' }),
    }
    const result = await syncFeed(endless, () => [], { imports: store.imports, institutions: [] }, now)
    expect(result).toMatchObject({ error: { code: 'unavailable' } })
    expect(store.connections[0]?.cursor).toBeNull()
  })
})
