import { z } from 'zod'
import { type Instant, InstantSchema } from '@/contracts'
import type { GraphMessage } from './outlook'

const MAX_JSON = 2 * 1024 * 1024
const MAX_ATTACHMENT = 5 * 1024 * 1024
const Id = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9_+=/.-]+$/)
  .refine((value) => value !== '.' && value !== '..')
const Address = z.object({ emailAddress: z.object({ address: z.string().max(254).nullish() }).nullish() }).nullish()
const Metadata = z.object({
  id: Id,
  receivedDateTime: InstantSchema,
  subject: z.string().max(1000).nullish(),
  from: Address,
  hasAttachments: z.boolean().optional(),
  '@removed': z.object({ reason: z.string().max(100).optional() }).optional(),
})
export type GraphMailMetadata = z.infer<typeof Metadata>
const Message = Metadata.extend({
  body: z.object({ contentType: z.enum(['text', 'html']), content: z.string().max(200000) }).nullish(),
  internetMessageHeaders: z
    .array(z.object({ name: z.string().max(128), value: z.string().max(4000) }))
    .max(100)
    .nullish(),
})
const Removed = z.object({ id: Id, '@removed': z.object({ reason: z.string().max(100).optional() }) })
const Change = z.union([Removed, Metadata])
export type GraphMailChange = z.infer<typeof Change>
const Page = z.object({
  value: z.array(Change).max(100),
  '@odata.nextLink': z.string().max(16000).optional(),
  '@odata.deltaLink': z.string().max(16000).optional(),
})
const Attachment = z.object({
  id: Id,
  name: z.string().max(254),
  contentType: z.string().max(128),
  size: z.number().int().nonnegative(),
  isInline: z.boolean(),
  '@odata.type': z.string().max(128),
})
export type GraphAttachment = z.infer<typeof Attachment>
const Folder = z.object({
  id: Id,
  displayName: z.string().min(1).max(255),
  childFolderCount: z.number().int().nonnegative(),
})
export type GraphFolder = z.infer<typeof Folder>

export class GraphReadError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super('No fue posible leer la fuente de correo')
  }
}
async function bounded(response: Response, limit: number): Promise<Uint8Array> {
  if (Number(response.headers.get('content-length') ?? 0) > limit) throw new GraphReadError(413)
  const reader = response.body?.getReader()
  if (!reader) throw new GraphReadError(502)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.length
      if (size > limit) {
        await reader.cancel()
        throw new GraphReadError(413)
      }
      chunks.push(part.value)
    }
  } finally {
    reader.releaseLock()
  }
  const result = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
}

/** GET exclusivamente dentro de una carpeta elegida. Mail.Read permite todo el buzón; esta restricción es de Saldo. */
export class GraphMailboxClient {
  private readonly base: string
  private readonly folder: string
  constructor(
    folderId: string,
    private readonly token: () => Promise<string>,
    private readonly send: typeof fetch = fetch,
  ) {
    this.folder = Id.parse(folderId)
    this.base = `https://graph.microsoft.com/v1.0/me/mailFolders/${encodeURIComponent(this.folder)}/messages`
  }
  private link(raw: string, delta: boolean): URL {
    const url = URL.canParse(raw) ? new URL(raw) : null
    if (url?.origin !== 'https://graph.microsoft.com' || url.username || url.password || url.hash || url.port)
      throw new GraphReadError(400)
    const path = url.pathname.split('/')
    let folder: string | undefined, tail: string[]
    if (path[3]?.toLowerCase() === 'mailfolders') {
      folder = path[4]
      tail = path.slice(5)
    } else {
      const bracket = path[3]?.match(/^mailfolders\('([^']+)'\)$/i)
      folder = bracket?.[1]
      tail = path.slice(4)
    }
    let same = false
    try {
      same = folder !== undefined && decodeURIComponent(folder) === this.folder
    } catch {}
    if (
      path[1] !== 'v1.0' ||
      path[2] !== 'me' ||
      !same ||
      tail.join('/').toLowerCase() !== (delta ? 'messages/delta' : 'messages')
    )
      throw new GraphReadError(400)
    const allowed = new Set(['$skiptoken', '$deltatoken', '$top', '$select', '$filter', '$orderby', 'changeType'])
    // Graph pagina la lista histórica con un desplazamiento numérico, además de los tokens opacos.
    if (
      !delta &&
      /^\d{1,10}$/.test(url.searchParams.get('$skip') ?? '') &&
      url.searchParams.getAll('$skip').length === 1
    )
      allowed.add('$skip')
    if ([...url.searchParams.keys()].some((key) => !allowed.has(key))) throw new GraphReadError(400)
    return url
  }
  private async get(url: URL | string): Promise<Response> {
    const response = await this.send(url, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(20000),
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        Accept: 'application/json',
        Prefer: 'IdType="ImmutableId", outlook.body-content-type="text", odata.maxpagesize=25',
      },
    })
    if (!response.ok) {
      const raw = response.headers.get('retry-after'),
        seconds = raw && /^\d{1,3}$/.test(raw) ? Number(raw) : null
      throw new GraphReadError(response.status, seconds !== null && seconds <= 120 ? seconds : null)
    }
    return response
  }
  private async json(url: URL | string): Promise<unknown> {
    return JSON.parse(new TextDecoder().decode(await bounded(await this.get(url), MAX_JSON)))
  }
  /** Solo una rama elegida por la persona; no recorre el buzón ni incluye carpetas ocultas. */
  async folders(
    parent: string | null = null,
    page: string | null = null,
  ): Promise<{ folders: GraphFolder[]; next: string | null }> {
    const path =
      parent === null
        ? '/v1.0/me/mailFolders'
        : `/v1.0/me/mailFolders/${encodeURIComponent(Id.parse(parent))}/childFolders`
    const check = (raw: string) => {
      const url = new URL(raw)
      if (
        url.origin !== 'https://graph.microsoft.com' ||
        url.pathname !== path ||
        url.username ||
        url.password ||
        url.hash ||
        [...url.searchParams.keys()].some((k) => !['$select', '$top', '$skiptoken', '$skip'].includes(k))
      )
        throw new GraphReadError(400)
      return url
    }
    const url = page ? check(page) : new URL(path, 'https://graph.microsoft.com')
    if (!page) {
      url.searchParams.set('$select', 'id,displayName,childFolderCount')
      url.searchParams.set('$top', '100')
    }
    const result = z
      .object({ value: z.array(Folder).max(100), '@odata.nextLink': z.string().max(16000).optional() })
      .parse(await this.json(url))
    const next = result['@odata.nextLink'] ?? null
    if (next) check(next)
    return { folders: result.value, next }
  }
  async folderInfo(): Promise<GraphFolder> {
    const url = new URL(`https://graph.microsoft.com/v1.0/me/mailFolders/${encodeURIComponent(this.folder)}`)
    url.searchParams.set('$select', 'id,displayName,childFolderCount')
    const result = Folder.parse(await this.json(url))
    if (result.id !== this.folder) throw new GraphReadError(502)
    return result
  }
  async history(period: { from: Instant; to: Instant }, page: string | null = null) {
    const from = InstantSchema.parse(period.from),
      to = InstantSchema.parse(period.to)
    if (from >= to) throw new GraphReadError(400)
    const url = page ? this.link(page, false) : new URL(this.base)
    if (!page) {
      url.searchParams.set('$filter', `receivedDateTime ge ${from} and receivedDateTime lt ${to}`)
      url.searchParams.set('$orderby', 'receivedDateTime asc')
      url.searchParams.set('$top', '25')
      url.searchParams.set('$select', 'id,receivedDateTime,subject,from,hasAttachments')
    }
    const data = Page.parse(await this.json(url))
    if (data['@odata.deltaLink']) throw new GraphReadError(502)
    const next = data['@odata.nextLink'] ?? null
    if (next) this.link(next, false)
    return {
      items: data.value.filter(
        (message): message is GraphMailMetadata =>
          !message['@removed'] &&
          'receivedDateTime' in message &&
          message.receivedDateTime >= from &&
          message.receivedDateTime < to,
      ),
      next,
    }
  }
  async changes(page: string | null = null) {
    const url = page ? this.link(page, true) : new URL(`${this.base}/delta`)
    // Sin filtro de fechas: Graph limita a 5000 mensajes las consultas delta filtradas. El histórico usa list paginado.
    if (!page) url.searchParams.set('$select', 'id,receivedDateTime,subject,from,hasAttachments')
    const data = Page.parse(await this.json(url)),
      next = data['@odata.nextLink'] ?? null,
      cursor = data['@odata.deltaLink'] ?? null
    if ((next === null) === (cursor === null)) throw new GraphReadError(502)
    if (next) this.link(next, true)
    if (cursor) this.link(cursor, true)
    return { items: data.value, next, cursor }
  }
  async message(id: string): Promise<GraphMessage> {
    const url = new URL(`${this.base}/${encodeURIComponent(Id.parse(id))}`)
    url.searchParams.set('$select', 'id,receivedDateTime,subject,from,body,internetMessageHeaders,hasAttachments')
    const message = Message.parse(await this.json(url))
    if (message.id !== id) throw new GraphReadError(502)
    if (message['@removed']) throw new GraphReadError(410)
    return {
      id: message.id,
      receivedDateTime: message.receivedDateTime,
      subject: message.subject ?? null,
      from: { emailAddress: { address: message.from?.emailAddress?.address ?? null } },
      body: message.body ?? null,
      internetMessageHeaders: message.internetMessageHeaders ?? null,
    }
  }
  async attachments(messageId: string): Promise<readonly GraphAttachment[]> {
    const url = new URL(`${this.base}/${encodeURIComponent(Id.parse(messageId))}/attachments`)
    url.searchParams.set('$select', 'id,name,contentType,size,isInline')
    url.searchParams.set('$top', '25')
    const page = z
      .object({ value: z.array(Attachment).max(25), '@odata.nextLink': z.string().optional() })
      .parse(await this.json(url))
    if (page['@odata.nextLink']) throw new GraphReadError(413)
    return page.value.filter(
      (a) =>
        a['@odata.type'] === '#microsoft.graph.fileAttachment' &&
        !a.isInline &&
        a.size > 0 &&
        a.size <= MAX_ATTACHMENT &&
        /\.(pdf|xlsx?|csv|ofx)$/i.test(a.name),
    )
  }
  async attachment(messageId: string, attachment: GraphAttachment): Promise<Uint8Array> {
    const item = Attachment.parse(attachment)
    if (
      item['@odata.type'] !== '#microsoft.graph.fileAttachment' ||
      item.isInline ||
      item.size > MAX_ATTACHMENT ||
      !/\.(pdf|xlsx?|csv|ofx)$/i.test(item.name)
    )
      throw new GraphReadError(400)
    const bytes = await bounded(
      await this.get(
        `${this.base}/${encodeURIComponent(Id.parse(messageId))}/attachments/${encodeURIComponent(item.id)}/$value`,
      ),
      MAX_ATTACHMENT,
    )
    if (bytes.length !== item.size) throw new GraphReadError(502)
    return bytes
  }
}
