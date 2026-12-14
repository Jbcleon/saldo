import { z } from 'zod'
import { PRODUCT_KINDS } from './ledger'
import { InstantSchema, LabelSchema } from './primitives'

// Instituciones y lo que cada una permite.

/** Minúsculas, números y guiones. */
export const SLUG = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/
/** Identificador estable y legible. Es texto, no una lista cerrada: agregar una institución no cambia este contrato. */
export const InstitutionIdSchema = z.string().max(40).regex(SLUG).brand<'InstitutionId'>()
export type InstitutionId = z.infer<typeof InstitutionIdSchema>

/** `institucion.fuente`. Identifica al adaptador que leyó un documento o un mensaje. */
export const SourceIdSchema = z
  .string()
  .max(80)
  .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)+$/)
  .brand<'SourceId'>()
export type SourceId = z.infer<typeof SourceIdSchema>

/** Por dónde llega. Son los mismos valores que `IdempotencyKey.source`. `api` queda para Open Finance y aún no se usa. */
export const IMPORT_CHANNELS = ['file', 'email', 'api'] as const
export type ImportChannel = (typeof IMPORT_CHANNELS)[number]

export const DOCUMENT_FORMATS = ['csv', 'xls', 'xlsx', 'ofx', 'pdf'] as const
export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number]

export const SOURCE_CAPABILITIES = ['movements', 'balances', 'statement', 'installments', 'foreign_currency'] as const
export type SourceCapability = (typeof SOURCE_CAPABILITIES)[number]

/**
 * En qué se basa el conocimiento del formato. Se muestra siempre, para no presentar un formato supuesto como verificado:
 *
 * - `standard`: es una norma o un modelo público, como OFX. No consta que la institución lo siga al pie de la letra.
 * - `issuer`: lo publicó la institución.
 * - `third_party`: lo describen otros proyectos públicos. Nadie lo comprobó aquí con un documento real.
 * - `synthetic`: es una suposición razonable, solo para probar el recorrido.
 */
export const FORMAT_EVIDENCE = ['standard', 'issuer', 'third_party', 'synthetic'] as const
export type FormatEvidence = (typeof FORMAT_EVIDENCE)[number]

export const SourceProfileSchema = z.strictObject({
  id: SourceIdSchema,
  channel: z.enum(IMPORT_CHANNELS),
  label: LabelSchema,
  /** Solo en `file`. */
  formats: z.array(z.enum(DOCUMENT_FORMATS)),
  products: z.array(z.enum(PRODUCT_KINDS)).min(1),
  provides: z.array(z.enum(SOURCE_CAPABILITIES)).min(1),
  evidence: z.enum(FORMAT_EVIDENCE),
})
export type SourceProfile = z.infer<typeof SourceProfileSchema>

export const InstitutionProfileSchema = z
  .strictObject({ id: InstitutionIdSchema, name: LabelSchema, sources: z.array(SourceProfileSchema).min(1) })
  .refine(({ id, sources }) => sources.every((source) => source.id.startsWith(`${id}.`)), {
    message: 'source_prefix',
    path: ['sources'],
  })
  .refine(({ sources }) => new Set(sources.map((source) => source.id)).size === sources.length, {
    message: 'duplicated_source',
    path: ['sources'],
  })
  .refine(({ sources }) => sources.every(({ channel, formats }) => (channel === 'file') === formats.length > 0), {
    message: 'formats',
    path: ['sources'],
  })
export type InstitutionProfile = z.infer<typeof InstitutionProfileSchema>

/**
 * De dónde salió un movimiento vigente. `manual`: lo escribió la persona y nada externo lo respalda. `imported`: nació de un
 * registro importado. `reconciled`: además de su origen, se vinculó con al menos un registro de otra fuente.
 */
export const MOVEMENT_ORIGINS = ['manual', 'imported', 'reconciled'] as const
export type MovementOrigin = (typeof MOVEMENT_ORIGINS)[number]

/** Documento o mensaje que respalda un asiento: lo originó (`confirmed`) o se vinculó con él después (`linked`). */
export const EvidenceSchema = z.strictObject({
  recordId: z.uuid(),
  institutionId: InstitutionIdSchema,
  sourceId: SourceIdSchema,
  documentName: LabelSchema,
  receivedAt: InstantSchema,
  state: z.enum(['confirmed', 'linked']),
})
export type Evidence = z.infer<typeof EvidenceSchema>
