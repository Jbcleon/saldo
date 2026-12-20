import {
  type ConnectionRef,
  fail,
  ok,
  type ParsedSource,
  type ReceiveImportRequest,
  ReceiveImportRequestSchema,
  type Result,
} from '@/contracts'
import { toRecords } from '@/domain/ingestion/records'
import { toLabel } from '@/domain/ingestion/text'
import { civilDate } from '../dates'
import type { FeedItem, Institution, SourceAdapter } from './adapters'
import { readWith } from './registry'

/** Normalización compartida por recepción interactiva y detección en nube. No escribe ni confirma movimientos. */
export function prepareFeedItem<T>(
  { key, name, receivedAt, value }: FeedItem<T>,
  connection: ConnectionRef,
  institutions: readonly Institution[],
  adaptersOf: (institution: Institution) => readonly SourceAdapter<T>[],
): Result<ReceiveImportRequest> {
  const reading = readWith(value, institutions, adaptersOf, null)
  if (!reading.ok) return reading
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
      issuedOn: parsed.issuedOn ?? civilDate(new Date(receivedAt)),
    },
    sections: toRecords(sections, key),
    notices: parsed.notices,
  })
  return request.success ? ok(request.data) : fail('format_unrecognized', 'invalid_result')
}
