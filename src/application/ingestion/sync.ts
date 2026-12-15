import {
  type CalendarDate,
  CursorSchema,
  fail,
  type Instant,
  ok,
  type ParsedSource,
  ReceiveImportRequestSchema,
  type Result,
  type SyncGap,
} from '@/contracts'
import { toRecords } from '@/domain/ingestion/records'
import { toLabel } from '@/domain/ingestion/text'
import { type Clock, civilDate } from '../dates'
import type { ImportStore } from '../ports'
import type { FeedItem, FeedPage, IncrementalFeed, Institution, SourceAdapter } from './adapters'
import { readWith } from './registry'

/** Cuánto se relee si el proveedor ya no conserva el punto de avance, o la primera vez. */
const WINDOW_DAYS = 30
/** Se relee un poco antes de la última vez: lo repetido se reconoce por su clave y lo tardío no se pierde. */
const OVERLAP_DAYS = 2
/** Más páginas que esto no es una sincronización incremental. Se corta sin avanzar el punto. */
const MAX_PAGES = 200

export type SyncSummary = {
  readonly added: number
  readonly known: number
  /** Mensajes que ningún adaptador reconoció. */
  readonly ignored: number
  /** Avisos de una institución conocida que no se pudieron leer. */
  readonly unreadable: number
  readonly gap: SyncGap | null
}

const DAY = 86_400_000
const instant = (time: number): Instant => new Date(time).toISOString()

type Start = { readonly cursor: string } | { readonly since: Instant }

/**
 * Lee lo nuevo de un proveedor. Cada elemento se recibe en su propia transacción y el punto solo avanza cuando todas las
 * páginas quedaron guardadas, así que repetirla tras una falla no pierde ni duplica nada. Si el proveedor olvidó el punto, se
 * relee una ventana y lo que quedó antes de ella se informa como una brecha.
 */
export async function syncFeed<T>(
  feed: IncrementalFeed<T>,
  adaptersOf: (institution: Institution) => readonly SourceAdapter<T>[],
  {
    imports,
    institutions,
  }: {
    readonly imports: Pick<ImportStore, 'startSync' | 'receive' | 'finishSync'>
    readonly institutions: readonly Institution[]
  },
  now: Clock = () => new Date(),
): Promise<Result<SyncSummary>> {
  const started = await imports.startSync({ connection: feed.connection })
  if (!started.ok) return started
  const { syncId, cursor, lastSyncedAt } = started.value

  const run = async (): Promise<Result<{ summary: SyncSummary; cursor: string }>> => {
    const time = now().getTime()
    const oldest = time - WINDOW_DAYS * DAY
    const resumed = lastSyncedAt === null ? oldest : Math.max(oldest, Date.parse(lastSyncedAt) - OVERLAP_DAYS * DAY)
    let from: Start = cursor === null ? { since: instant(oldest) } : { cursor }
    let gap: SyncGap | null = null
    let first = await readPage(feed, from, null)
    if (first.ok && first.value.state === 'expired' && cursor !== null) {
      from = { since: instant(resumed) }
      if (lastSyncedAt !== null && Date.parse(lastSyncedAt) < oldest) {
        gap = { from: day(lastSyncedAt), to: day(instant(oldest)) }
      }
      first = await readPage(feed, from, null)
    }
    const counts = { ...NOTHING }
    let next: string | null = null
    let reached: string | null = null
    for (let pages = 0; ; pages++) {
      const page: Result<FeedPage<T>> = pages === 0 ? first : await readPage(feed, from, next)
      if (!page.ok) return page
      if (page.value.state === 'expired' || pages >= MAX_PAGES) return fail('unavailable', 'feed')
      if (reached === null && page.value.cursor !== null) {
        const parsed = CursorSchema.safeParse(page.value.cursor)
        if (!parsed.success) return fail('unavailable', 'feed')
        reached = parsed.data
      }
      for (const item of page.value.items) {
        const received = await receiveItem(item, feed, adaptersOf, { imports, institutions })
        if (!received.ok) return received
        counts.added += received.value.added
        counts.known += received.value.known
        counts.ignored += received.value.ignored
        counts.unreadable += received.value.unreadable
      }
      next = page.value.nextPage
      if (next === null) {
        return reached === null ? fail('unavailable', 'feed') : ok({ summary: { ...counts, gap }, cursor: reached })
      }
    }
  }

  const result = await run()
  if (!result.ok) {
    const { code } = result.error
    const reason = code === 'unauthenticated' ? 'unauthorized' : code === 'unavailable' ? 'unavailable' : 'rejected'
    // Si tampoco se puede avisar, el turno vence solo.
    await imports.finishSync({ result: 'failed', syncId, reason })
    return result
  }
  const { summary, cursor: reached } = result.value
  const { gap, ignored, unreadable } = summary
  const finished = await imports.finishSync({ result: 'completed', syncId, cursor: reached, gap, ignored, unreadable })
  return finished.ok ? ok(summary) : finished
}

const day = (at: Instant): CalendarDate => civilDate(new Date(at))

async function readPage<T>(feed: IncrementalFeed<T>, from: Start, page: string | null): Promise<Result<FeedPage<T>>> {
  try {
    return await feed.read(from, page)
  } catch {
    return fail('unavailable', 'feed')
  }
}

const NOTHING = { added: 0, known: 0, ignored: 0, unreadable: 0 }
const UNREADABLE = { ...NOTHING, unreadable: 1 }

async function receiveItem<T>(
  { key, name, receivedAt, value }: FeedItem<T>,
  { connection }: IncrementalFeed<T>,
  adaptersOf: (institution: Institution) => readonly SourceAdapter<T>[],
  { imports, institutions }: { imports: Pick<ImportStore, 'receive'>; institutions: readonly Institution[] },
): Promise<Result<typeof NOTHING>> {
  const reading = readWith(value, institutions, adaptersOf, null)
  // Un mensaje que no se entiende no detiene a los demás, y tampoco se pierde en silencio: se cuenta.
  if (!reading.ok) return ok(reading.error.detail === undefined ? { ...NOTHING, ignored: 1 } : UNREADABLE)
  const { institution, adapter, parsed } = reading.value
  const sections = parsed.sections.map((section: ParsedSource['sections'][number]) => ({ section, accountId: null }))
  const request = ReceiveImportRequestSchema.safeParse({
    connection,
    institutionId: institution.id,
    sourceId: adapter.profile.id,
    adapterVersion: adapter.version,
    document: {
      key,
      name: toLabel(name) || adapter.profile.label,
      issuedOn: parsed.issuedOn ?? day(receivedAt),
    },
    sections: toRecords(sections, key),
    notices: parsed.notices,
  })
  if (!request.success) return ok(UNREADABLE)
  const received = await imports.receive(request.data)
  if (!received.ok) return received
  const { outcome, added, known } = received.value
  return ok(outcome === 'replayed' ? { ...NOTHING, known: added + known } : { ...NOTHING, added, known })
}
