import { describe, expect, it, vi } from 'vitest'
import { bankMailCandidate } from '@/infrastructure/ingestion/mail/bank-candidates'
import { GraphMailboxClient } from '@/infrastructure/ingestion/mail/graph-http'
import { PUBLIC_BANK_NOTIFICATION_SENDERS } from '@/infrastructure/ingestion/mail/public-senders'

const period = { from: '2020-01-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' }
const item = {
  id: 'synthetic-id',
  receivedDateTime: '2026-12-01T12:00:00.000Z',
  from: { emailAddress: { address: PUBLIC_BANK_NOTIFICATION_SENDERS[0] } },
  subject: 'Cargo en Cuenta.',
}
describe('Graph de solo lectura y carpeta delimitada', () => {
  it('lee metadatos del periodo sin descargar cuerpos ni adjuntos indiscriminadamente', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ value: [item] }))
    const client = new GraphMailboxClient('bank-folder', async () => 'synthetic-token', send)
    expect((await client.history(period)).items).toHaveLength(1)
    const [url, options] = send.mock.calls[0] ?? []
    expect(String(url)).toContain('/mailFolders/bank-folder/messages?')
    expect(new URL(String(url)).searchParams.get('$select')).not.toContain('body')
    expect(options).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit' })
  })
  it('sigue un desplazamiento de Graph solo en el historial de la misma carpeta', async () => {
    const url = "https://graph.microsoft.com/v1.0/me/mailFolders('bank-folder')/messages"
    const next = `${url}?$skip=25`
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ value: [item], '@odata.nextLink': next }))
      .mockResolvedValueOnce(Response.json({ value: [item] }))
    const client = new GraphMailboxClient('bank-folder', async () => 'synthetic-token', send)
    expect((await client.history(period)).next).toBe(next)
    expect((await client.history(period, next)).items).toHaveLength(1)
    await expect(client.history(period, `${url}?$skip=25&$skip=26`)).rejects.toThrow()
    await expect(client.history(period, `${url}?$skip=invalid`)).rejects.toThrow()
    await expect(client.changes(`${url}/delta?$skip=25`)).rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('rechaza enlaces de otra carpeta o servicio antes de enviar el token', async () => {
    const send = vi.fn<typeof fetch>()
    const client = new GraphMailboxClient('bank-folder', async () => 'synthetic-token', send)
    await expect(
      client.history(period, 'https://graph.microsoft.com/v1.0/me/mailFolders/other/messages?$skiptoken=x'),
    ).rejects.toThrow()
    await expect(client.history(period, 'https://example.test/private')).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
  })
  it('separa delta del histórico sin aplicar el filtro delta limitado a 5000 mensajes', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        value: [],
        '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/bank-folder/messages/delta?$deltatoken=x',
      }),
    )
    const client = new GraphMailboxClient('bank-folder', async () => 'synthetic-token', send)
    expect((await client.changes()).cursor).toContain('$deltatoken')
    expect(new URL(String(send.mock.calls[0]?.[0])).searchParams.has('$filter')).toBe(false)
  })
  it('solo descarga adjuntos de archivo compatibles; no sigue adjuntos de referencia ni enlaces externos', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        value: [
          {
            id: 'reference',
            name: 'cartola.pdf',
            contentType: 'application/pdf',
            size: 100,
            isInline: false,
            '@odata.type': '#microsoft.graph.referenceAttachment',
          },
        ],
      }),
    )
    const client = new GraphMailboxClient('bank-folder', async () => 'synthetic-token', send)
    expect(await client.attachments('synthetic-id')).toEqual([])
    expect(send).toHaveBeenCalledOnce()
  })
  it('identifica referencias del propietario sin afirmar autenticidad ni inventar movimientos', () => {
    expect(bankMailCandidate(PUBLIC_BANK_NOTIFICATION_SENDERS[0], 'Compra con Tarjeta de Crédito.')).toBe('notice')
    expect(bankMailCandidate(PUBLIC_BANK_NOTIFICATION_SENDERS[1], 'Transferencia entre Mis Cuentas.')).toBe('notice')
    expect(bankMailCandidate(PUBLIC_BANK_NOTIFICATION_SENDERS[0], 'Formato no examinado')).toBe('unrecognized')
    expect(bankMailCandidate(`${PUBLIC_BANK_NOTIFICATION_SENDERS[0]}.attacker.test`, 'Cargo en Cuenta.')).toBeNull()
  })
})

it('conserva tombstones mínimos de delta sin inventar fechas ni volver a descargar el mensaje', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      value: [{ id: 'removed-id', '@removed': { reason: 'deleted' } }, item],
      '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/bank-folder/messages/delta?$deltatoken=next',
    }),
  )
  const page = await new GraphMailboxClient('bank-folder', async () => 'synthetic-token', send).changes()
  expect(page.items[0]).toEqual({ id: 'removed-id', '@removed': { reason: 'deleted' } })
  expect(page.items).toHaveLength(2)
  expect(send).toHaveBeenCalledOnce()
})

it('rechaza segmentos de ruta en lugar de IDs antes de pedir autorización', () => {
  expect(() => new GraphMailboxClient('..', async () => 'synthetic')).toThrow()
})
