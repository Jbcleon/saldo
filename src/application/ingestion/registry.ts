import {
  fail,
  type ImportNotice,
  type InstitutionId,
  ok,
  type ParsedSource,
  ParsedSourceSchema,
  type Result,
} from '@/contracts'
import { checkSection } from '@/domain/ingestion/check'
import type { Institution, SourceAdapter } from './adapters'

export type Reading<T> = {
  readonly institution: Institution
  readonly adapter: SourceAdapter<T>
  readonly parsed: ParsedSource
}

/**
 * Elige el adaptador por el contenido y traduce. Nunca adivina entre dos: si varios reconocen lo mismo, o solo coincide la
 * estructura y nadie dijo la institución, falla con `format_unrecognized`.
 *
 * Lo que devuelve un adaptador se valida antes de usarlo, y sus saldos se comprueban aquí: ninguno puede omitirlo.
 */
export function readWith<T>(
  input: T,
  institutions: readonly Institution[],
  adaptersOf: (institution: Institution) => readonly SourceAdapter<T>[],
  chosen: InstitutionId | null,
): Result<Reading<T>> {
  const recognized = institutions
    .filter(({ id }) => chosen === null || id === chosen)
    .flatMap((institution) =>
      adaptersOf(institution).map((adapter) => ({ institution, adapter, certainty: adapter.recognizes(input) })),
    )
  const certain = recognized.filter(({ certainty }) => certainty === 'certain')
  const usable = certain.length > 0 || chosen === null ? certain : recognized.filter((item) => item.certainty !== null)
  const [found, ...others] = usable
  if (found === undefined) return fail('format_unrecognized')
  if (others.length > 0) return fail('format_unrecognized', 'ambiguous')
  const { institution, adapter } = found
  const result = adapter.parse(input)
  const parsed = ParsedSourceSchema.safeParse(result.ok ? result.value : null)
  // Se reconoció la fuente y aun así no se entiende: `detail` la nombra, porque su formato pudo cambiar.
  if (!parsed.success) return fail('format_unrecognized', adapter.profile.id)
  const { issuedOn, sections, notices } = parsed.data
  const checks = sections.flatMap((section): ImportNotice[] =>
    checkSection(section).map((notice) => ({ ...notice, locator: section.account.unit })),
  )
  return ok({ institution, adapter, parsed: { issuedOn, sections, notices: [...notices, ...checks].slice(0, 200) } })
}
