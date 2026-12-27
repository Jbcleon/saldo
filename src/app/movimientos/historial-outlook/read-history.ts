import { type DetectionStore, type OpeningBasis, openingDecision } from '@/application/ingestion/detections'
import { CalendarDateSchema, type DetectionPage, fail, ok, type SourceMovement } from '@/contracts'

export type HistoryFilters = {
  descripcion: string
  desde: string
  hasta: string
  referencia: string
  tipo: string
}

type HistoryMovement = {
  id: string
  reference: string | null
  movement: SourceMovement
  prepare: { id: string; after: string | null } | null
}

const TARGET_MATCHES = 20
// read_detections devuelve hasta 20 avisos. Un tramo puede revisar 500 avisos.
const MAX_PAGES = 25
const SCAN_TIME_MS = 5_000

const fold = (text: string) => text.normalize('NFC').toLocaleLowerCase('es-CL')

export function validateFilters({ desde, hasta, referencia, tipo }: HistoryFilters): string | null {
  if (
    (desde && !CalendarDateSchema.safeParse(desde).success) ||
    (hasta && !CalendarDateSchema.safeParse(hasta).success)
  )
    return 'Ingresa fechas válidas.'
  if (desde && hasta && desde > hasta) return 'La fecha Desde debe ser anterior o igual a Hasta.'
  if (referencia && !/^[A-Za-z0-9]{4}$/.test(referencia))
    return 'Ingresa los últimos cuatro caracteres de la referencia.'
  if (tipo && tipo !== 'abono' && tipo !== 'cargo') return 'Selecciona Abonos o Cargos.'
  return null
}

function collect(
  records: DetectionPage['records'],
  filters: HistoryFilters,
  matches: HistoryMovement[],
  after: string | null,
  basis?: OpeningBasis,
): void {
  const search = fold(filters.descripcion)
  const suffix = fold(filters.referencia)
  for (const { id, request } of records) {
    const prepare =
      basis &&
      request &&
      request.sections.length === 1 &&
      request.sections[0]?.records.length === 1 &&
      openingDecision(request, basis) === 'same_day'
        ? { id, after }
        : null
    for (const { account, records } of request?.sections ?? []) {
      const reference = account.ref?.slice(-4) ?? null
      if (suffix && (reference === null || fold(reference) !== suffix)) continue
      for (const { key, content } of records) {
        if (content.type !== 'movement') continue
        const { movement } = content
        if (search && !fold(movement.description).includes(search)) continue
        if (filters.desde && movement.occurredOn < filters.desde) continue
        if (filters.hasta && movement.occurredOn > filters.hasta) continue
        if (filters.tipo && movement.direction !== (filters.tipo === 'abono' ? 'in' : 'out')) continue
        matches.push({ id: `${id}-${key}`, reference, movement, prepare })
      }
    }
  }
}

export async function readHistory(
  store: Pick<DetectionStore, 'read'>,
  after: string | null,
  filters: HistoryFilters,
  basis?: OpeningBasis,
) {
  const filtered = Object.values(filters).some(Boolean)
  const matches: HistoryMovement[] = []
  const deadline = Date.now() + SCAN_TIME_MS
  let next = after
  for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex += 1) {
    const page = await store.read({ after: next, kind: 'ready' })
    if (!page.ok) return page
    if (page.value.next && page.value.next === next) return fail('unavailable', 'detection')
    collect(page.value.records, filters, matches, next, basis)
    next = page.value.next
    // Termina siempre al final de una página del almacén para retomar sin omitir coincidencias.
    if (!next || !filtered || matches.length >= TARGET_MATCHES) return ok({ matches, next, canContinue: false })
    if (Date.now() >= deadline) break
  }
  return ok({ matches, next, canContinue: true })
}
