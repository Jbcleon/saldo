import type { FeedItem, IncrementalFeed, MailMessage } from '@/application/ingestion/adapters'
import { fail, ok } from '@/contracts'

export type SimulatedMail = MailMessage & { readonly id: string }

/**
 * Un buzón de mentira que se comporta como Gmail: cada mensaje aumenta un contador de historia, se lee por páginas desde un
 * punto y la historia antigua se borra. Vive en memoria y no se conecta a nada.
 */
export class SimulatedMailbox implements IncrementalFeed<MailMessage> {
  readonly connection = { channel: 'email', provider: 'gmail-simulado' } as const
  readonly #messages: SimulatedMail[] = []
  /** Historia que el proveedor ya borró. */
  #forgotten = 0
  #failure: { page: number; code: 'unavailable' | 'unauthenticated' } | null = null

  constructor(
    messages: readonly SimulatedMail[] = [],
    private readonly pageSize = 20,
  ) {
    this.deliver(...messages)
  }

  deliver(...messages: readonly SimulatedMail[]) {
    this.#messages.push(...messages)
  }

  /** Olvida toda la historia hasta ahora, como hace el proveedor después de un tiempo. Los mensajes siguen ahí. */
  forgetHistory() {
    this.#forgotten = this.#messages.length
  }

  /** La próxima vez que se lea esa página, falla. */
  failAt(page: number, code: 'unavailable' | 'unauthenticated' = 'unavailable') {
    this.#failure = { page, code }
  }

  async read(from: Parameters<IncrementalFeed<MailMessage>['read']>[0], page: string | null) {
    const number = page === null ? 0 : Number(page)
    if (this.#failure?.page === number) {
      const { code } = this.#failure
      this.#failure = null
      return fail(code, 'simulated')
    }
    const start = 'cursor' in from ? Number(from.cursor) : 0
    if ('cursor' in from && start < this.#forgotten) return ok({ state: 'expired' as const })
    const since = 'since' in from ? Date.parse(from.since) : Number.NEGATIVE_INFINITY
    const matching = this.#messages.slice(start).filter(({ receivedAt }) => Date.parse(receivedAt) >= since)
    const at = number * this.pageSize
    const items = matching.slice(at, at + this.pageSize).map(
      ({ id, ...value }): FeedItem<MailMessage> => ({
        key: id,
        name: value.subject,
        receivedAt: value.receivedAt,
        value,
      }),
    )
    return ok({
      ...{ state: 'page' as const, items, cursor: String(this.#messages.length) },
      nextPage: at + this.pageSize < matching.length ? String(number + 1) : null,
    })
  }
}
