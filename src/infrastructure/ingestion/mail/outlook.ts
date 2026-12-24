import type { FeedItem, FeedPage, IncrementalFeed, MailMessage } from '@/application/ingestion/adapters'
import { type ConnectionRef, fail, type Instant, ok, type Result } from '@/contracts'
import { type Answer, failureOf, instantOf, succeeded } from './answers'
import { bodyText } from './content'
import { addressOf, isAuthentic, type MailHeader } from './headers'

/*
 * Outlook mediante Microsoft Graph, según su documentación pública
 * (https://learn.microsoft.com/en-us/graph/delta-query-messages). Solo se leen mensajes: basta el permiso delegado
 * `Mail.Read`, porque `Mail.ReadBasic` no entrega el cuerpo. Nada de esto se probó con una cuenta real.
 */

/** Un `message` con los campos que se piden en `$select`. */
export type GraphMessage = {
  readonly id: string
  readonly receivedDateTime: string
  readonly subject?: string | null
  readonly from?: { readonly emailAddress?: { readonly address?: string | null } | null } | null
  readonly body?: { readonly contentType: 'text' | 'html'; readonly content: string } | null
  readonly internetMessageHeaders?: readonly MailHeader[] | null
  readonly '@removed'?: { readonly reason: string }
}
export type GraphPage = {
  readonly value: readonly GraphMessage[]
  readonly '@odata.nextLink'?: string
  readonly '@odata.deltaLink'?: string
}

/** Solo enlaces emitidos para este recurso; nunca se siguen otros destinos. */
function deltaLink(link: string): URL | null {
  try {
    const url = new URL(link)
    return url.origin === 'https://graph.microsoft.com' &&
      /^\/v1\.0\/me\/mailfolders(?:\/[^/]+|\('[^']+'\))\/messages\/delta$/i.test(url.pathname) &&
      !url.username &&
      !url.password &&
      !url.hash
      ? url
      : null
  } catch {
    return null
  }
}

/** Donde se piden los cambios de la bandeja de entrada. */
export const GRAPH_DELTA = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta'

/**
 * La llamada que se usa. La primera vez va con `$filter=receivedDateTime ge {since}`, `$select` de los campos de
 * `GraphMessage` y `Prefer: outlook.body-content-type="text"`; después se sigue el enlace que devolvió.
 */
export interface GraphApi {
  delta(request: { readonly link: string } | { readonly since: Instant }): Promise<Answer<GraphPage>>
}

/** Graph olvida un punto respondiendo 410, o un 4xx con este código. */
const EXPIRED = new Set(['syncStateNotFound', 'resyncRequired'])

function expired({ status, body }: { status: number; body?: unknown }): boolean {
  const code = (body as { error?: { code?: unknown } } | undefined)?.error?.code
  return status === 410 || (status >= 400 && status < 500 && typeof code === 'string' && EXPIRED.has(code))
}

/** Lo mínimo para leer un aviso. `null` si se borró o le falta lo esencial. */
export function graphMessage(message: GraphMessage): FeedItem<MailMessage> | null {
  const receivedAt = instantOf(message.receivedDateTime)
  if (message['@removed'] || receivedAt === null || !message.body || message.body.content.length > 200_000) return null
  const from = addressOf(message.from?.emailAddress?.address ?? '')
  const subject = message.subject ?? ''
  // En Outlook personal se observaron resultados de Exchange sin identificador y con mx.microsoft.com.
  const headers = message.internetMessageHeaders ?? []
  const authenticated =
    isAuthentic(headers, from, { authservId: null }) || isAuthentic(headers, from, { authservId: 'mx.microsoft.com' })
  const text = bodyText(message.body.content, message.body.contentType)
  return { key: message.id, name: subject, receivedAt, value: { from, authenticated, subject, receivedAt, text } }
}

/**
 * La bandeja de entrada de Outlook leída de a poco. El punto para seguir llega en la última página de cada vuelta, así que
 * solo se guarda cuando se leyeron todas.
 */
export class OutlookFeed implements IncrementalFeed<MailMessage> {
  readonly connection: ConnectionRef

  constructor(
    private readonly api: GraphApi,
    provider = 'outlook',
  ) {
    this.connection = { channel: 'email', provider }
  }

  async read(
    from: { readonly cursor: string } | { readonly since: Instant },
    page: string | null,
  ): Promise<Result<FeedPage<MailMessage>>> {
    // Solo se siguen enlaces al mismo servicio.
    if (page !== null && deltaLink(page) === null) return fail('unavailable', 'mail')
    if ('cursor' in from && deltaLink(from.cursor) === null) return fail('unavailable', 'mail')
    const request = page !== null ? { link: page } : 'cursor' in from ? { link: from.cursor } : { since: from.since }
    const answer = await this.api.delta(request)
    if (!succeeded(answer)) return expired(answer) ? ok({ state: 'expired' }) : failureOf(answer.status)
    const next = answer.body['@odata.nextLink'] ?? null
    const last = answer.body['@odata.deltaLink']
    const token = last === undefined ? null : (deltaLink(last)?.searchParams.get('$deltatoken') ?? null)
    if ((next !== null && deltaLink(next) === null) || token === '') return fail('unavailable', 'mail')
    if ((next === null) === (token === null)) return fail('unavailable', 'mail')
    const items: FeedItem<MailMessage>[] = []
    for (const message of answer.body.value) {
      if (message['@removed']) continue
      const item = graphMessage(message)
      if (item === null) return fail('unavailable', 'mail_message')
      items.push(item)
    }
    return ok({ state: 'page', items, nextPage: next, cursor: last ?? null })
  }
}
