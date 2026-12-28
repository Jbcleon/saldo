import type { LedgerReader } from '@/application/ports'
import type { Flow } from '@/components/movements/flow'
import { fail, type Movement, type MovementQuery, ok, type Result, type StatementMovement } from '@/contracts'
import { readMovementPage } from './read-page'

type ActivityReader = Pick<LedgerReader, 'movements' | 'statementHistory'>
type ActivityItem = Movement | StatementMovement
type ActivityPage = { items: ActivityItem[]; nextCursor: string | null }
const cursorFormat = /^activity:([a-f0-9-]{36})?:([a-f0-9-]{36})?$/i

async function mergePage(query: MovementQuery, reader: ActivityReader): Promise<Result<ActivityPage>> {
  if (!reader.statementHistory || query.status) return reader.movements(query)
  const cursors = cursorFormat.exec(query.cursor ?? '')
  let ledgerCursor = cursors ? (cursors[1] ?? null) : query.cursor
  let historyCursor = cursors?.[2] ?? null
  const [ledger, history] = await Promise.all([
    reader.movements({ ...query, cursor: ledgerCursor }),
    reader.statementHistory({ ...query, cursor: historyCursor }),
  ])
  if (!ledger.ok) return ledger
  if (!history.ok) return history

  const items: ActivityItem[] = []
  let ledgerIndex = 0
  let historyIndex = 0
  while (items.length < query.limit) {
    const entry = ledger.value.items[ledgerIndex]
    const statement = history.value.items[historyIndex]
    if (entry && (!statement || entry.occurredOn >= statement.occurredOn)) {
      items.push(entry)
      ledgerCursor = entry.id
      ledgerIndex++
    } else if (statement) {
      items.push(statement)
      historyCursor = statement.id
      historyIndex++
    } else {
      break
    }
  }
  const more =
    ledgerIndex < ledger.value.items.length ||
    ledger.value.nextCursor ||
    historyIndex < history.value.items.length ||
    history.value.nextCursor
  return ok({ items, nextCursor: more ? `activity:${ledgerCursor ?? ''}:${historyCursor ?? ''}` : null })
}

export async function readActivity(
  query: MovementQuery,
  flow: Flow,
  reader: ActivityReader,
): Promise<Result<ActivityPage>> {
  if (!reader.statementHistory || query.status) return readMovementPage(query, flow, reader)
  if (flow === 'all') return mergePage(query, reader)

  const items: ActivityItem[] = []
  let cursor = query.cursor
  // Como en Movimientos, continuar desde la última fila leída si el signo deja la página incompleta.
  for (let scan = 0; scan < 5; scan++) {
    const page = await mergePage({ ...query, cursor, limit: query.limit - items.length }, reader)
    if (!page.ok) return page
    items.push(
      ...page.value.items.filter(({ amount }) =>
        flow === 'credits' ? BigInt(amount.minor) > 0n : BigInt(amount.minor) < 0n,
      ),
    )
    cursor = page.value.nextCursor
    if (!cursor || items.length === query.limit) break
  }
  return ok({ items, nextCursor: cursor })
}

export function activityPageNumber(raw: string | undefined, cursor: string | null): number {
  if (!raw || !/^[1-9]\d{0,8}$/.test(raw)) return cursor ? 2 : 1
  return Number(raw)
}

/** Los enlaces conservan el cursor al avanzar. Al abrir un número directamente, se salta por lotes. */
export async function readNumberedActivity(
  query: MovementQuery,
  flow: Flow,
  reader: ActivityReader,
  page: number,
): Promise<Result<ActivityPage>> {
  let skip = query.cursor ? 0 : (page - 1) * query.limit
  let cursor = query.cursor
  const items: ActivityItem[] = []
  for (let reads = 0; reads < 20; reads++) {
    const limit = skip ? Math.min(skip, 100) : query.limit - items.length
    const batch = await readActivity({ ...query, cursor, limit }, flow, reader)
    if (!batch.ok) return batch
    cursor = batch.value.nextCursor
    if (skip) {
      skip -= batch.value.items.length
    } else {
      items.push(...batch.value.items)
    }
    if (!cursor || items.length === query.limit) return ok({ items, nextCursor: cursor })
  }
  return fail('unavailable', 'movement_page')
}
