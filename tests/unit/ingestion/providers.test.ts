import { describe, expect, it, vi } from 'vitest'
import type { IncrementalFeed, MailMessage } from '@/application/ingestion/adapters'
import { syncFeed } from '@/application/ingestion/sync'
import { ok } from '@/contracts'
import { INSTITUTIONS } from '@/infrastructure/ingestion/institutions'
import { type Answer, instantOf } from '@/infrastructure/ingestion/mail/answers'
import { bodyText } from '@/infrastructure/ingestion/mail/content'
import { type GmailApi, GmailFeed, type GmailMessage, gmailMessage } from '@/infrastructure/ingestion/mail/gmail'
import { addressOf, isAuthentic } from '@/infrastructure/ingestion/mail/headers'
import {
  GRAPH_DELTA,
  type GraphApi,
  type GraphMessage,
  graphMessage,
  OutlookFeed,
} from '@/infrastructure/ingestion/mail/outlook'
import { expectOk } from '../domain/support'
import { MemoryStore, now } from './support'

const sender = ['avisos', 'bancochile.cl'].join('@')
const headers = [
  { name: 'From', value: `Avisos <${sender}>` },
  { name: 'Subject', value: 'Cargo en Cuenta' },
  { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass header.from=bancochile.cl' },
]
const text = 'compra por $1.000 con cargo a Cuenta ****0099 en COMERCIO FICTICIO el 10/01/2026 10:00'
const gmail = (id: string): GmailMessage => ({
  id,
  internalDate: String(Date.parse('2026-01-19T15:00:00Z')),
  payload: { mimeType: 'text/plain', headers, body: { data: Buffer.from(text).toString('base64url') } },
})
const graph = (id: string): GraphMessage => ({
  id,
  receivedDateTime: '2026-01-19T15:00:00Z',
  subject: 'Cargo en Cuenta',
  from: { emailAddress: { address: sender } },
  body: { contentType: 'text', content: text },
  internetMessageHeaders: [{ name: 'Authentication-Results', value: 'dmarc=pass header.from=bancochile.cl' }],
})
const success = <T>(body: T): Answer<T> => ({ status: 200, body })
const setup = (feed: IncrementalFeed<MailMessage>) => {
  const store = new MemoryStore()
  return {
    store,
    sync: () => syncFeed(feed, ({ mails }) => mails, { imports: store.imports, institutions: INSTITUTIONS }, now),
  }
}
function gmailApi(): GmailApi {
  return {
    profile: vi.fn(async () => success({ historyId: '10' })),
    list: vi.fn(async ({ pageToken }) =>
      success(pageToken === null ? { messages: [{ id: 'a' }], nextPageToken: 'page2' } : { messages: [{ id: 'b' }] }),
    ),
    history: vi.fn(async () => success({ historyId: '11' })),
    get: vi.fn(async (id) => success(gmail(id))),
  }
}

describe('proveedores de correo con respuestas sintéticas, sin red', () => {
  it('Gmail conserva el checkpoint inicial, recorre todas las páginas y no duplica al repetir', async () => {
    const api = gmailApi()
    const { sync, store } = setup(new GmailFeed(api))
    expect(expectOk(await sync())).toMatchObject({ added: 2 })
    expect(store.connections[0]?.cursor).toBe('10')
    expect(store.records).toHaveLength(2)
    expect(expectOk(await sync())).toMatchObject({ added: 0 })
    expect(api.history).toHaveBeenCalledWith({ startHistoryId: '10', pageToken: null })
    expect(store.connections[0]?.cursor).toBe('11')
  })

  it('Gmail no avanza si falla una página y recupera sin duplicar lo ya persistido', async () => {
    const api = gmailApi()
    const read = api.get
    api.get = vi.fn(async (id) => (id === 'b' ? { status: 503 } : read(id)))
    const { sync, store } = setup(new GmailFeed(api))
    expect(await sync()).toMatchObject({ error: { code: 'unavailable' } })
    expect(store.connections[0]?.cursor).toBeNull()
    expect(store.records).toHaveLength(1)
    api.get = read
    expect(expectOk(await sync())).toMatchObject({ added: 1, known: 1 })
    expect(store.records).toHaveLength(2)
  })

  it('Gmail relee una ventana cuando venció la historia y registra una brecha', async () => {
    const api = gmailApi()
    const { sync, store } = setup(new GmailFeed(api))
    expectOk(await sync())
    const connection = store.connections[0]
    if (!connection) throw new Error('sin conexión')
    connection.lastSyncedAt = '2025-11-01T15:00:00Z'
    api.history = async () => ({ status: 404 })
    expect(expectOk(await sync())).toMatchObject({ known: 2, gap: { from: '2025-11-01', to: '2025-12-21' } })
  })

  it('un aviso que no se puede leer impide avanzar, en ambos proveedores', async () => {
    const api = gmailApi()
    api.get = async (id) => success({ ...gmail(id), internalDate: 'inválida' })
    const gmailContext = setup(new GmailFeed(api))
    expect(await gmailContext.sync()).toMatchObject({ error: { code: 'unavailable', detail: 'mail_message' } })
    expect(gmailContext.store.connections[0]).toMatchObject({
      cursor: null,
      lastSyncedAt: null,
      attempt: { state: 'unavailable' },
    })
    const outlookContext = setup(
      new OutlookFeed({
        delta: async () =>
          success({
            value: [{ ...graph('a'), body: { contentType: 'text', content: 'x'.repeat(200001) } }],
            '@odata.deltaLink': `${GRAPH_DELTA}?$deltatoken=fin`,
          }),
      }),
    )
    expect(await outlookContext.sync()).toMatchObject({ error: { code: 'unavailable', detail: 'mail_message' } })
    expect(outlookContext.store.connections[0]).toMatchObject({
      cursor: null,
      lastSyncedAt: null,
      attempt: { state: 'unavailable' },
    })
  })

  it('Outlook conserva el enlace opaco final, incluidas sus opciones, tras persistir todo', async () => {
    const next = `${GRAPH_DELTA}?$skiptoken=pagina2`
    const last = `${GRAPH_DELTA}?$deltatoken=opaque%2Btoken&$select=id`
    const delta = vi.fn<GraphApi['delta']>(async (request) =>
      success(
        'link' in request && request.link === next
          ? { value: [graph('b')], '@odata.deltaLink': last }
          : { value: [graph('a')], '@odata.nextLink': next },
      ),
    )
    const { sync, store } = setup(new OutlookFeed({ delta }))
    expect(expectOk(await sync())).toMatchObject({ added: 2 })
    expect(store.connections[0]?.cursor).toBe(last)
    delta.mockImplementation(async () => success({ value: [], '@odata.deltaLink': last }))
    expect(expectOk(await sync())).toMatchObject({ added: 0 })
    expect(delta).toHaveBeenLastCalledWith({ link: last })
  })

  it('Outlook no avanza ante fallo intermedio, permiso retirado ni checkpoint ausente', async () => {
    const next = `${GRAPH_DELTA}?$skiptoken=2`
    const delta = vi.fn<GraphApi['delta']>(async (request) =>
      'link' in request ? { status: 503 } : success({ value: [graph('a')], '@odata.nextLink': next }),
    )
    const { sync, store } = setup(new OutlookFeed({ delta }))
    expect(await sync()).toMatchObject({ error: { code: 'unavailable' } })
    expect(store.connections[0]?.cursor).toBeNull()
    expect(store.records).toHaveLength(1)
    delta.mockImplementation(async () => ({ status: 403 }))
    expect(await sync()).toMatchObject({ error: { code: 'unauthenticated' } })
    expect(store.connections[0]?.attempt?.state).toBe('unauthorized')
    delta.mockImplementation(async () => success({ value: [] }))
    expect(await sync()).toMatchObject({ error: { code: 'unavailable' } })
    expect(store.connections[0]?.cursor).toBeNull()
  })

  it('Outlook relee tras 410 y deduplica, sin cambiar el proceso común', async () => {
    const last = `${GRAPH_DELTA}?$deltatoken=fin`
    const delta = vi.fn<GraphApi['delta']>(async () => success({ value: [graph('a')], '@odata.deltaLink': last }))
    const { sync, store } = setup(new OutlookFeed({ delta }))
    expectOk(await sync())
    delta.mockImplementation(async (request) =>
      'link' in request ? { status: 410 } : success({ value: [graph('a')], '@odata.deltaLink': last }),
    )
    expect(expectOk(await sync())).toMatchObject({ added: 0, known: 1 })
    expect(store.records).toHaveLength(1)
  })

  it('Outlook rechaza enlaces ajenos o malformados antes de entregarlos al puerto', async () => {
    const delta = vi.fn<GraphApi['delta']>()
    const feed = new OutlookFeed({ delta })
    for (const link of [
      'https://example.org/?$deltatoken=x',
      'no-url',
      `${GRAPH_DELTA}#x`,
      'https://graph.microsoft.com/v1.0/me/sendMail?$deltatoken=x',
    ]) {
      expect(await feed.read({ cursor: link }, null)).toMatchObject({ error: { code: 'unavailable' } })
    }
    expect(delta).not.toHaveBeenCalled()
    delta.mockImplementation(async () =>
      success({ value: [], '@odata.deltaLink': 'https://example.org/?$deltatoken=x' }),
    )
    expect(await feed.read({ since: now().toISOString() }, null)).toMatchObject({ error: { code: 'unavailable' } })
  })

  it('el proceso genérico exige un checkpoint válido y admite uno entregado solo al final', async () => {
    for (const checkpoint of [null, '', 'x'.repeat(8193)]) {
      const feed: IncrementalFeed<MailMessage> = {
        connection: { channel: 'email', provider: 'tercero-sintetico' },
        read: async () => ok({ state: 'page', items: [], nextPage: null, cursor: checkpoint }),
      }
      const { sync, store } = setup(feed)
      expect(await sync()).toMatchObject({ error: { code: 'unavailable' } })
      expect(store.connections[0]?.cursor).toBeNull()
    }
    const { sync, store } = setup({
      connection: { channel: 'email', provider: 'tercero-sintetico' },
      read: async (_, page) =>
        ok({ state: 'page', items: [], nextPage: page === null ? '2' : null, cursor: page === null ? null : 'opaco' }),
    })
    expectOk(await sync())
    expect(store.connections[0]?.cursor).toBe('opaco')
  })
})

describe('normalización del mensaje y procedencia', () => {
  it('lee texto y HTML sin ejecutar contenido, y mantiene distintas las dos compras idénticas', () => {
    expect(gmailMessage(gmail('a'))).toMatchObject({ key: 'a', value: { authenticated: true, text } })
    expect(graphMessage(graph('b'))).toMatchObject({ key: 'b', value: { authenticated: true, text } })
    expect(
      bodyText('<head>oculto</head><p>Compra&nbsp;$1.000</p><script>ignorar()</script><div>A&amp;B</div>', 'html'),
    ).toBe('Compra $1.000\nA&B')
    expect(gmailMessage({ ...gmail('a'), labelIds: ['SPAM'] })).toBeNull()
    expect(graphMessage({ ...graph('b'), '@removed': { reason: 'deleted' } })).toBeNull()
  })

  it('no confía en un resultado posterior, un dominio distinto ni una dirección ambigua', () => {
    const fake = { name: 'Authentication-Results', value: 'ajeno.example; dmarc=pass header.from=bancochile.cl' }
    expect(isAuthentic([fake, ...headers], sender, { authservId: 'mx.google.com' })).toBe(false)
    expect(isAuthentic(headers, 'avisos@example.org', { authservId: 'mx.google.com' })).toBe(false)
    expect(addressOf('a@example.org, b@example.org')).toBe('')
    expect(graphMessage({ ...graph('a'), internetMessageHeaders: [] })?.value.authenticated).toBe(false)
  })

  it('acepta el identificador de Outlook con versión y rechaza otros identificadores', () => {
    const verified = {
      name: 'Authentication-Results',
      value: 'mx.microsoft.com 1; spf=pass; dmarc=pass header.from=bancochile.cl',
    }
    const original = graph('a')
    expect(graphMessage({ ...original, internetMessageHeaders: [verified] })?.value.authenticated).toBe(true)
    for (const value of ['mx.microsoft.com 2', 'mx.microsoft.com.example 1', 'mx.google.com 1']) {
      const other = { ...verified, value: verified.value.replace('mx.microsoft.com 1', value) }
      expect(graphMessage({ ...original, internetMessageHeaders: [other, verified] })?.value.authenticated).toBe(false)
    }
  })

  it('rechaza cuerpos excesivos y fechas fuera del rango representable', () => {
    expect(instantOf(9e15)).toBeNull()
    expect(instantOf('sin fecha')).toBeNull()
    expect(graphMessage({ ...graph('a'), body: { contentType: 'text', content: 'x'.repeat(200001) } })).toBeNull()
    expect(gmailMessage({ ...gmail('a'), internalDate: 'NaN' })).toBeNull()
  })
})
