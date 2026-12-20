import type {
  ConnectionRef,
  DocumentFormat,
  Instant,
  InstitutionId,
  InstitutionProfile,
  ParsedSource,
  Result,
  SourceProfile,
} from '@/contracts'

/*
 * Los puntos de extensión de la ingesta. Agregar una institución es implementar `Institution` con sus adaptadores y
 * registrarla; nada de lo que recibe, concilia o contabiliza cambia.
 *
 * Un lector conoce un formato y ninguna institución. Un adaptador conoce un documento de una institución y ningún formato
 * de archivo: recibe el contenido ya leído.
 */

/** El número de una celda viaja como texto decimal exacto, nunca como `number`. La fecha es civil. */
export type Cell = { readonly kind: 'text' | 'number' | 'date'; readonly value: string } | null
export type Sheet = { readonly name: string; readonly rows: readonly (readonly Cell[])[] }

/** Un trozo de texto y el espacio horizontal que ocupa en su página: en un PDF, la columna solo se deduce de ahí. */
export type Fragment = { readonly from: number; readonly to: number; readonly text: string }
export type TextLine = readonly Fragment[]

/** Un elemento de OFX. Tiene un valor o tiene hijos. */
export type OfxElement = { readonly name: string; readonly value: string; readonly children: readonly OfxElement[] }

export type DocumentContent =
  | { readonly kind: 'table'; readonly sheets: readonly Sheet[] }
  | { readonly kind: 'text'; readonly pages: readonly (readonly TextLine[])[] }
  | { readonly kind: 'ofx'; readonly root: OfxElement }

/** Lee un formato de archivo. No ejecuta nada de él: ni macros, ni fórmulas, ni scripts. */
export interface DocumentReader {
  readonly format: DocumentFormat
  /** Por el contenido, no por la extensión ni por el tipo que declare quien lo envía. */
  matches(bytes: Uint8Array): boolean
  /** Falla con `document_unreadable`, también si excede un límite. */
  read(bytes: Uint8Array, options?: { readonly password?: string }): Promise<Result<DocumentContent>>
}

export type SourceDocument = { readonly format: DocumentFormat; readonly content: DocumentContent }

/** Un mensaje, con lo mínimo para leerlo. Su cuerpo no se guarda. */
export type MailMessage = {
  /** Dirección del remitente, sin el nombre visible. */
  readonly from: string
  /** Si el proveedor comprobó que el dominio del remitente es auténtico. Sin esto, un aviso puede ser falso. */
  readonly authenticated: boolean
  readonly subject: string
  readonly receivedAt: Instant
  /** Texto sin formato. */
  readonly text: string
}

/**
 * Traduce lo que entrega una fuente a hechos normalizados. No conoce cuentas de Saldo, no consulta nada y no decide qué se
 * registra.
 */
export interface SourceAdapter<Input> {
  readonly profile: SourceProfile
  /** Sube cuando cambia lo que se obtiene del mismo documento. */
  readonly version: number
  /**
   * `certain` si el contenido identifica a la institución y a la fuente. `possible` si solo la estructura coincide: se usa
   * únicamente cuando la persona dice de qué institución es. `null` si no le corresponde.
   */
  recognizes(input: Input): 'certain' | 'possible' | null
  /** Lo que no se puede leer se informa como aviso; lo que no se entiende en absoluto falla con `format_unrecognized`. */
  parse(input: Input): Result<ParsedSource>
}

export interface Institution {
  readonly id: InstitutionId
  readonly name: string
  readonly documents: readonly SourceAdapter<SourceDocument>[]
  readonly mails: readonly SourceAdapter<MailMessage>[]
}

/** Lo que la interfaz muestra de una institución: sale de sus adaptadores, así que no se puede declarar algo que no existe. */
export const profileOf = ({ id, name, documents, mails }: Institution): InstitutionProfile => ({
  id,
  name,
  sources: [...documents, ...mails].map(({ profile }) => profile),
})

/** Un elemento nuevo del proveedor. `key` es su identificador allí. */
export type FeedItem<T> = {
  readonly key: string
  readonly name: string
  readonly receivedAt: Instant
  readonly value: T
}
export type FeedPage<T> =
  | {
      readonly state: 'page'
      readonly items: readonly FeedItem<T>[]
      /** `null` en la última. */
      readonly nextPage: string | null
      /** Punto seguro para la próxima lectura. Puede llegar en cualquier página; null si aún no está disponible.
       * Se conserva el primero recibido y solo se guarda tras persistir todas las páginas. */
      readonly cursor: string | null
    }
  /** El proveedor ya no conserva lo que hubo desde ese punto. */
  | { readonly state: 'expired' }

/**
 * Un proveedor que se lee de a poco: hoy un buzón, más adelante Open Finance. Solo lectura. Falla con `unavailable` si no
 * responde y con `unauthenticated` si se retiró el permiso.
 */
export interface IncrementalFeed<T> {
  readonly connection: ConnectionRef
  read(
    from: { readonly cursor: string } | { readonly since: Instant },
    page: string | null,
  ): Promise<Result<FeedPage<T>>>
}
