import type { FeedItem, FeedPage, IncrementalFeed, MailMessage } from '@/application/ingestion/adapters'
import { type ConnectionRef, fail, type Instant, ok, type Result } from '@/contracts'
import { type Answer, failureOf, instantOf, succeeded } from './answers'
import { bodyText } from './content'
import { addressOf, isAuthentic, type MailHeader } from './headers'

/*
 * Gmail, según la referencia pública de su API (https://developers.google.com/workspace/gmail/api/guides/sync). Solo se
 * leen mensajes: basta el permiso `gmail.readonly`. Nada de esto se probó con una cuenta real.
 */

/** Una parte de un mensaje (`MessagePart`). `body.data` va en base64url. */
export type GmailPart = {
  readonly mimeType: string
  readonly headers?: readonly MailHeader[]
  readonly body?: { readonly data?: string }
  readonly parts?: readonly GmailPart[]
}
/** `users.messages.get` con `format=full`. `internalDate` son milisegundos, como texto. */
export type GmailMessage = {
  readonly id: string
  readonly internalDate: string
  readonly labelIds?: readonly string[]
  readonly payload: GmailPart
}
type Listed = { readonly messages?: readonly { readonly id: string }[]; readonly nextPageToken?: string }
type History = {
  readonly history?: readonly { readonly messagesAdded?: readonly { readonly message: { readonly id: string } }[] }[]
  readonly historyId: string
  readonly nextPageToken?: string
}

/** Las llamadas que se usan, con sus parámetros y respuestas documentados. */
export interface GmailApi {
  /** `users.getProfile`. */
  profile(): Promise<Answer<{ readonly historyId: string }>>
  /** `users.messages.list` con `q`. */
  list(query: { readonly q: string; readonly pageToken: string | null }): Promise<Answer<Listed>>
  /** `users.history.list` con `historyTypes=messageAdded`. Responde 404 si ya no conserva ese punto. */
  history(query: { readonly startHistoryId: string; readonly pageToken: string | null }): Promise<Answer<History>>
  /** `users.messages.get` con `format=full`. */
  get(id: string): Promise<Answer<GmailMessage>>
}

/** Gmail firma su resultado de autenticación con este nombre. Por comprobar con un mensaje real. */
const AUTHSERV_ID = 'mx.google.com'
/** Ni el spam ni la papelera son avisos. */
const SKIPPED = new Set(['SPAM', 'TRASH', 'DRAFT', 'SENT'])
/** Partes que se revisan como máximo, para no recorrer un mensaje armado para eso. */
const MAX_PARTS = 100

const headerOf = (headers: readonly MailHeader[] | undefined, name: string) =>
  headers?.find((header) => header.name.toLowerCase() === name)?.value ?? ''

/** El primer cuerpo de texto, o si no hay, el primero en HTML. */
function bodyOf(payload: GmailPart): { data: string; type: 'text' | 'html'; charset: string } | null {
  const queue = [payload]
  const found: Partial<Record<'text' | 'html', GmailPart>> = {}
  for (let seen = 0; queue.length && seen < MAX_PARTS; seen++) {
    const part = queue.shift() as GmailPart
    const mime = part.mimeType.toLowerCase()
    const type = mime === 'text/plain' ? 'text' : mime === 'text/html' ? 'html' : null
    if (type && part.body?.data && !found[type]) found[type] = part
    queue.push(...(part.parts ?? []).slice(0, MAX_PARTS - seen - queue.length))
  }
  const type = found.text ? 'text' : found.html ? 'html' : null
  const part = type && found[type]
  if (!type || !part?.body?.data) return null
  const charset = headerOf(part.headers, 'content-type').match(/charset="?([\w-]+)/i)?.[1] ?? 'utf-8'
  return { data: part.body.data, type, charset }
}

function decode(data: string, charset: string): string | null {
  try {
    if (data.length > 270_000) return null
    return new TextDecoder(charset, { fatal: true }).decode(Buffer.from(data, 'base64url'))
  } catch {
    return null
  }
}

/** Lo mínimo para leer un aviso. `null` si no es un mensaje recibido o le falta lo esencial. */
export function gmailMessage(message: GmailMessage): FeedItem<MailMessage> | null {
  if (message.labelIds?.some((label) => SKIPPED.has(label))) return null
  const receivedAt = instantOf(Number(message.internalDate))
  const body = bodyOf(message.payload)
  const content = body && decode(body.data, body.charset)
  if (receivedAt === null || content === null || content.length > 200_000) return null
  const { headers = [] } = message.payload
  const from = addressOf(headerOf(headers, 'from'))
  const subject = headerOf(headers, 'subject')
  const authenticated = isAuthentic(headers, from, { authservId: AUTHSERV_ID })
  const value = { from, authenticated, subject, receivedAt, text: bodyText(content, body?.type ?? 'text') }
  return { key: message.id, name: subject, receivedAt, value }
}

/**
 * Un buzón de Gmail leído de a poco. La primera vez lista desde una fecha y anota el punto de la historia que había antes de
 * empezar; después lee solo lo agregado desde ese punto.
 */
export class GmailFeed implements IncrementalFeed<MailMessage> {
  readonly connection: ConnectionRef

  constructor(
    private readonly api: GmailApi,
    provider = 'gmail',
  ) {
    this.connection = { channel: 'email', provider }
  }

  async read(
    from: { readonly cursor: string } | { readonly since: Instant },
    page: string | null,
  ): Promise<Result<FeedPage<MailMessage>>> {
    if ('cursor' in from) {
      const answer = await this.api.history({ startHistoryId: from.cursor, pageToken: page })
      if (answer.status === 404) return ok({ state: 'expired' as const })
      if (!succeeded(answer)) return failureOf(answer.status)
      const ids = answer.body.history?.flatMap(({ messagesAdded = [] }) =>
        messagesAdded.map(({ message }) => message.id),
      )
      return this.page(ids ?? [], answer.body.nextPageToken, page === null ? answer.body.historyId : null)
    }
    let cursor: string | null = null
    if (page === null) {
      const profile = await this.api.profile()
      if (!succeeded(profile)) return failureOf(profile.status)
      cursor = profile.body.historyId
    }
    const q = `after:${Math.floor(Date.parse(from.since) / 1000)}`
    const answer = await this.api.list({ q, pageToken: page })
    if (!succeeded(answer)) return failureOf(answer.status)
    return this.page(answer.body.messages?.map(({ id }) => id) ?? [], answer.body.nextPageToken, cursor)
  }

  private async page(
    ids: readonly string[],
    next: string | undefined,
    cursor: string | null,
  ): Promise<Result<FeedPage<MailMessage>>> {
    const items: FeedItem<MailMessage>[] = []
    for (const id of new Set(ids)) {
      const answer = await this.api.get(id)
      // Se borró mientras se leía.
      if (answer.status === 404) continue
      if (!succeeded(answer)) return failureOf(answer.status)
      if (answer.body.labelIds?.some((label) => SKIPPED.has(label))) continue
      const item = gmailMessage(answer.body)
      // Una lectura fallida nunca equivale a un mensaje ausente.
      if (item === null) return fail('unavailable', 'mail_message')
      items.push(item)
    }
    return ok({ state: 'page', items, nextPage: next ?? null, cursor })
  }
}
