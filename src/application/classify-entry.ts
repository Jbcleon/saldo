import { type ClassifyEntryRequest, ClassifyEntryRequestSchema, fail, type PostedEntry, type Result } from '@/contracts'
import { classify } from '@/domain/ledger'
import type { CategoryStore, LedgerReader, LedgerWriter } from './ports'

/**
 * Reemplaza las categorías de un movimiento, sin tocar su asiento. Las divisiones deben sumar exactamente su importe
 * original. Una categoría archivada solo se conserva si el movimiento ya la tenía.
 */
export async function classifyEntry(
  command: ClassifyEntryRequest,
  {
    reader,
    ledger,
    categories,
  }: {
    reader: Pick<LedgerReader, 'entryDetail'>
    ledger: Pick<LedgerWriter, 'classify'>
    categories: Pick<CategoryStore, 'list'>
  },
): Promise<Result<PostedEntry>> {
  const parsed = ClassifyEntryRequestSchema.safeParse(command)
  if (!parsed.success) return fail('invalid_input')
  const { entryId, splits } = parsed.data
  const [detail, known] = await Promise.all([reader.entryDetail(entryId), categories.list()])
  if (!detail.ok) return detail
  if (!known.ok) return known
  const shares = classify(detail.value.entry, splits)
  if (!shares.ok) return shares
  for (const { categoryId } of splits) {
    const category = known.value.find(({ id }) => id === categoryId)
    if (category === undefined) return fail('not_found', 'category')
    if (category.archived && !detail.value.splits.some((split) => split.categoryId === categoryId)) {
      return fail('invalid_input', 'archived_category')
    }
  }
  return ledger.classify(parsed.data)
}
