import {
  type AccountId,
  type DocumentFormat,
  fail,
  type InstitutionId,
  ok,
  type ParsedSource,
  type ReceivedImport,
  ReceiveImportRequestSchema,
  type Result,
  type SourceId,
} from '@/contracts'
import { toRecords } from '@/domain/ingestion/records'
import { toLabel } from '@/domain/ingestion/text'
import type { ImportStore } from '../ports'
import type { DocumentReader, Institution, SourceDocument } from './adapters'
import { type Reading, readWith } from './registry'

/** Un estado de cuenta pesa mucho menos. Se comprueba antes de leer nada. */
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024

export type UploadedDocument = {
  readonly name: string
  readonly bytes: Uint8Array
  /** La que eligió la persona, o `null` para reconocerla por el contenido. */
  readonly institutionId: InstitutionId | null
  /** Solo en memoria durante la lectura; nunca se incorpora a ReceiveImportRequest. */
  readonly password?: string
}

/** Con qué se leen los documentos. Lo arma la composición; los casos de uso no conocen ninguna institución. */
export type Catalog = { readonly readers: readonly DocumentReader[]; readonly institutions: readonly Institution[] }

export type InspectedDocument = {
  readonly institutionId: InstitutionId
  readonly sourceId: SourceId
  readonly format: DocumentFormat
  readonly parsed: ParsedSource
}

async function digest(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function read(
  { bytes, institutionId, password }: UploadedDocument,
  { readers, institutions }: Catalog,
): Promise<Result<Reading<SourceDocument> & { format: DocumentFormat }>> {
  if (bytes.length === 0 || bytes.length > MAX_DOCUMENT_BYTES) return fail('document_unreadable', 'size')
  const reader = readers.find((candidate) => candidate.matches(bytes))
  if (reader === undefined) return fail('format_unrecognized', 'file')
  const { format } = reader
  if (
    password !== undefined &&
    (format !== 'pdf' || typeof password !== 'string' || password.length < 1 || password.length > 256)
  )
    return fail('invalid_input', 'document_password')
  const content = await reader.read(bytes, password === undefined ? undefined : { password })
  if (!content.ok) return content
  const reading = readWith(
    { format, content: content.value },
    institutions,
    ({ documents }) => documents.filter(({ profile }) => profile.formats.includes(format)),
    institutionId,
  )
  return reading.ok ? ok({ ...reading.value, format }) : reading
}

/** Muestra lo que contiene un documento, sin guardar nada. */
export async function inspectDocument(
  document: UploadedDocument,
  catalog: Catalog,
): Promise<Result<InspectedDocument>> {
  const reading = await read(document, catalog)
  if (!reading.ok) return reading
  const { institution, adapter, parsed, format } = reading.value
  return ok({ institutionId: institution.id, sourceId: adapter.profile.id, format, parsed })
}

/**
 * Recibe un documento. `accounts` dice a qué cuenta corresponde cada sección, en su orden; `null` deja fuera esa sección. Se
 * vuelve a leer el archivo: lo que muestra la vista previa no se acepta de vuelta como si fuera la fuente.
 */
export async function importDocument(
  document: UploadedDocument & { readonly accounts: readonly (AccountId | null)[] },
  { imports, ...catalog }: Catalog & { readonly imports: Pick<ImportStore, 'receive'> },
): Promise<Result<ReceivedImport>> {
  const reading = await read(document, catalog)
  if (!reading.ok) return reading
  const { institution, adapter, parsed } = reading.value
  const { accounts, bytes, name } = document
  if (accounts.length !== parsed.sections.length) return fail('invalid_input', 'accounts')
  const assigned = parsed.sections.flatMap((section, index) => {
    const accountId = accounts[index] ?? null
    return accountId === null ? [] : [{ section, accountId }]
  })
  const request = ReceiveImportRequestSchema.safeParse({
    connection: { channel: 'file', provider: 'archivos' },
    institutionId: institution.id,
    sourceId: adapter.profile.id,
    adapterVersion: adapter.version,
    document: {
      key: await digest(bytes),
      name: toLabel(name) || adapter.profile.label,
      issuedOn: parsed.issuedOn,
    },
    sections: toRecords(assigned, null),
    notices: parsed.notices,
  })
  return request.success ? imports.receive(request.data) : fail('invalid_input', 'document')
}
