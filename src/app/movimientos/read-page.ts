import type { LedgerReader } from '@/application/ports'
import type { Flow } from '@/components/movements/flow'
import { type MovementPage, type MovementQuery, ok, type Result } from '@/contracts'

/** Filtro de presentación por efecto firmado en la cuenta, nunca por clase contable del asiento. */
export async function readMovementPage(
  query: MovementQuery,
  flow: Flow,
  reader: Pick<LedgerReader, 'movements'>,
): Promise<Result<MovementPage>> {
  if (flow === 'all') return reader.movements(query)
  const items: MovementPage['items'] = []
  let cursor = query.cursor
  // Lecturas acotadas. Si quedan páginas por examinar, el cursor continúa desde la última leída, sin perder coincidencias.
  for (let scan = 0; scan < 5; scan++) {
    const result = await reader.movements({ ...query, cursor, limit: query.limit - items.length })
    if (!result.ok) return result
    items.push(
      ...result.value.items.filter(({ amount }) =>
        flow === 'credits' ? BigInt(amount.minor) > 0n : BigInt(amount.minor) < 0n,
      ),
    )
    cursor = result.value.nextCursor
    if (!cursor || items.length === query.limit) break
  }
  return ok({ items, nextCursor: cursor })
}
