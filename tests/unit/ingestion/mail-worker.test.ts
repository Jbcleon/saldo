import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { INSTITUTIONS } from '@/infrastructure/ingestion/institutions'
import { type GraphMailMetadata, GraphReadError } from '@/infrastructure/ingestion/mail/graph-http'
import { PUBLIC_BANK_NOTIFICATION_SENDERS } from '@/infrastructure/ingestion/mail/public-senders'
import {
  type MailDetection,
  type MailJob,
  type MailJobWriter,
  processMailbox,
} from '@/infrastructure/ingestion/mail/worker'

const sourceKey = (id: string) => createHash('sha256').update(`outlook\0${id}`).digest('hex')
const fixture = (id = 'synthetic-id'): GraphMailMetadata => ({
  id,
  receivedDateTime: '2026-01-20T12:00:00.000Z',
  from: { emailAddress: { address: PUBLIC_BANK_NOTIFICATION_SENDERS[1] } },
  subject: 'Transferencia a Terceros.',
})
const job: MailJob = {
  period: { from: '2020-01-01T00:00:00.000Z', to: '2026-01-21T00:00:00.000Z' },
  liveFrom: '2026-01-21T00:00:00.000Z',
  checkpoint: { phase: 'history', page: null, cursor: null },
  readerVersion: 'a'.repeat(64),
  approvedSources: [],
}
const setup = () => {
  const saved: MailDetection[] = []
  const writer: MailJobWriter = {
    known: vi.fn(async () => []),
    commit: vi.fn(async (rows) => {
      saved.push(...rows)
    }),
    fail: vi.fn(async () => {}),
  }
  const client = {
    history: vi.fn(async () => ({ items: [fixture()], next: null as string | null })),
    changes: vi.fn(async () => ({ items: [], next: null, cursor: 'synthetic-delta' })),
    message: vi.fn(async (id: string) => ({
      id,
      receivedDateTime: '2026-01-20T12:00:00.000Z',
      subject: 'Transferencia a Terceros.',
      from: { emailAddress: { address: PUBLIC_BANK_NOTIFICATION_SENDERS[1] } },
      body: { contentType: 'text' as const, content: 'Nombre y Apellido: Persona sintética\nMonto: $1.000' },
      internetMessageHeaders: [{ name: 'Authentication-Results', value: 'dmarc=pass header.from=bancochile.cl' }],
    })),
  }
  return { client, writer, saved }
}
it('sin lector aprobado guarda solo metadatos de candidatos; no lee cuerpos ni contabiliza', async () => {
  const { client, writer, saved } = setup()
  expect(await processMailbox(client, writer, job, INSTITUTIONS)).toEqual({ state: 'current', detected: 1 })
  expect(client.message).not.toHaveBeenCalled()
  expect(saved[0]).toMatchObject({ kind: 'unrecognized', request: null, sourceKey: sourceKey('synthetic-id') })
  expect(writer.commit).toHaveBeenLastCalledWith([], { phase: 'delta', page: null, cursor: 'synthetic-delta' })
})
it('no conserva mensajes personales ni descarga cuerpos de asuntos no reconocidos o cartolas', async () => {
  const { client, writer, saved } = setup()
  client.history.mockResolvedValue({
    items: [
      {
        ...fixture('personal'),
        from: { emailAddress: { address: 'persona@example.test' } },
        subject: 'Mensaje privado',
      },
      { ...fixture('unknown'), subject: 'Aviso no examinado' },
      {
        ...fixture('statement'),
        from: { emailAddress: { address: PUBLIC_BANK_NOTIFICATION_SENDERS[0] } },
        subject: 'Cartola Cuenta Corriente',
      },
    ],
    next: null,
  })
  await processMailbox(
    client,
    writer,
    { ...job, approvedSources: [{ id: 'banco-de-chile.avisos', version: 1 }] },
    INSTITUTIONS,
  )
  expect(saved.map((r) => r.kind)).toEqual(['unrecognized', 'document'])
  expect(JSON.stringify(saved)).not.toContain('Mensaje privado')
  expect(client.message).not.toHaveBeenCalled()
})
it('usa el normalizador existente solo con lector aprobado y deja movimientos pendientes', async () => {
  const { client, writer, saved } = setup()
  await processMailbox(
    client,
    writer,
    { ...job, approvedSources: [{ id: 'banco-de-chile.avisos', version: 1 }] },
    INSTITUTIONS,
  )
  expect(client.message).toHaveBeenCalledOnce()
  expect(saved[0]?.kind).toBe('ready')
  expect(saved[0]?.request?.document.key).toBe(sourceKey('synthetic-id'))
  expect(saved[0]?.request?.sections[0]?.accountId).toBeNull()
  expect(JSON.stringify(saved)).not.toContain('Authentication-Results')
})
it('no permite habilitar lectores sintéticos mediante una lista de aprobación', async () => {
  const { client, writer } = setup()
  await processMailbox(
    client,
    writer,
    { ...job, approvedSources: [{ id: 'banco-de-chile.avisos-abonos', version: 1 }] },
    INSTITUTIONS,
  )
  expect(client.message).not.toHaveBeenCalled()
})
it('no vuelve a descargar cuerpos conocidos y reconoce repeticiones dentro de la página', async () => {
  const { client, writer, saved } = setup()
  client.history.mockResolvedValue({ items: [fixture(), fixture(), fixture('other')], next: null })
  vi.mocked(writer.known).mockResolvedValue([sourceKey('other')])
  await processMailbox(
    client,
    writer,
    { ...job, approvedSources: [{ id: 'banco-de-chile.avisos', version: 1 }] },
    INSTITUTIONS,
  )
  expect(saved).toHaveLength(1)
  expect(client.message).toHaveBeenCalledOnce()
})
it('checkpoint y filas se entregan atómicamente; falla de persistencia no se declara exitosa', async () => {
  const { client, writer } = setup()
  vi.mocked(writer.commit).mockRejectedValue(new Error('synthetic-db-interruption'))
  expect((await processMailbox(client, writer, job, INSTITUTIONS)).state).toBe('failed')
  expect(client.changes).not.toHaveBeenCalled()
  expect(writer.fail).toHaveBeenCalledWith('unavailable')
})
it('un cursor vencido pide reenumeración, sin borrar evidencias ni inventar cobertura', async () => {
  const { client, writer } = setup()
  client.changes.mockRejectedValue(new GraphReadError(410))
  expect(
    await processMailbox(
      client,
      writer,
      { ...job, checkpoint: { phase: 'delta', page: null, cursor: 'old' } },
      INSTITUTIONS,
    ),
  ).toEqual({ state: 'partial', detected: 0 })
  expect(writer.commit).toHaveBeenCalledWith([], { phase: 'history', page: null, cursor: null }, true)
  expect(writer.fail).not.toHaveBeenCalled()
})
it('permiso revocado se distingue de una caída y no se presenta como sincronizado', async () => {
  const { client, writer } = setup()
  client.history.mockRejectedValue(new GraphReadError(401))
  expect((await processMailbox(client, writer, job, INSTITUTIONS)).state).toBe('failed')
  expect(writer.fail).toHaveBeenCalledWith('unauthorized')
  expect(writer.commit).not.toHaveBeenCalled()
})
it('límite de páginas conserva el siguiente enlace para continuar otra ejecución', async () => {
  const { client, writer } = setup()
  client.history.mockResolvedValue({ items: [fixture()], next: 'synthetic-next-page' })
  expect((await processMailbox(client, writer, job, INSTITUTIONS, { pages: 1 })).state).toBe('partial')
  expect(writer.commit).toHaveBeenCalledWith(expect.any(Array), {
    phase: 'history',
    page: 'synthetic-next-page',
    cursor: null,
  })
})

it('interrumpir una página conserva los resultados recibidos y reanuda esa misma página', async () => {
  const { client, writer, saved } = setup()
  client.history.mockResolvedValue({ items: [fixture('first'), fixture('second')], next: null })
  let ticks = 0
  const result = await processMailbox(client, writer, job, INSTITUTIONS, {
    milliseconds: 1,
    now: () => (++ticks < 4 ? 0 : 2),
  })
  expect(result.state).toBe('partial')
  expect(saved).toHaveLength(1)
  expect(writer.commit).toHaveBeenCalledWith(expect.any(Array), job.checkpoint)
})
it('la falta de autenticidad conserva solo un aviso no confiable, sin cuerpo ni propuesta financiera', async () => {
  const { client, writer, saved } = setup()
  const message = await client.message('synthetic-id')
  client.message.mockResolvedValue({ ...message, internetMessageHeaders: [] })
  await processMailbox(
    client,
    writer,
    { ...job, approvedSources: [{ id: 'banco-de-chile.avisos', version: 1 }] },
    INSTITUTIONS,
  )
  expect(saved[0]).toMatchObject({ kind: 'untrusted', request: null })
  expect(JSON.stringify(saved)).not.toContain('Persona sintética')
})

it('ante throttling conserva detecciones terminadas y deja el cursor en la misma página', async () => {
  const { client, writer, saved } = setup()
  client.history.mockResolvedValue({ items: [fixture('first'), fixture('second')], next: null })
  const first = await client.message('first')
  client.message.mockReset().mockResolvedValueOnce(first).mockRejectedValueOnce(new GraphReadError(429, 60))
  const result = await processMailbox(
    client,
    writer,
    { ...job, approvedSources: [{ id: 'banco-de-chile.avisos', version: 1 }] },
    INSTITUTIONS,
  )
  expect(result).toEqual({ state: 'failed', detected: 1 })
  expect(saved).toHaveLength(1)
  expect(writer.commit).toHaveBeenCalledWith(expect.any(Array), job.checkpoint)
  expect(writer.fail).toHaveBeenCalledWith('unavailable')
})
