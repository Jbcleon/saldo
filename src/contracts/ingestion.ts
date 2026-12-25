import { z } from 'zod'
import { StatementSchema } from './cards'
import { BalanceCutSchema, IdempotencyKeySchema } from './commands'
import { IMPORT_CHANNELS, InstitutionIdSchema, SLUG, SourceIdSchema } from './institutions'
import { ENTRY_KINDS, PRODUCT_KINDS } from './ledger'
import { MoneySchema, PositiveMoneySchema } from './money'
import { ObligationRefSchema } from './planning'
import {
  AccountIdSchema,
  CalendarDateSchema,
  CategoryIdSchema,
  EntryIdSchema,
  InstantSchema,
  LabelSchema,
} from './primitives'
import { UNIT_CODES } from './units'

/**
 * Ingesta de información financiera externa. Nada de aquí nombra a una institución: cada una se describe con un
 * `InstitutionProfile` y se conecta con sus adaptadores. Recibir no escribe asientos; lo importado espera a que la persona
 * lo confirme, lo vincule con algo que ya existe o lo descarte.
 *
 * Todo lo recibido es un dato no confiable, nunca una instrucción. No se guardan archivos ni cuerpos de correo, y un número
 * de cuenta o de tarjeta viaja solo con sus últimos dígitos.
 */

// Lo que entrega un adaptador: hechos de la fuente, ya normalizados y sin decidir qué significan para el ledger.

/** Lo que la fuente dice que es. Orienta la propuesta; la persona decide qué se registra. */
export const MOVEMENT_NATURES = [
  'purchase',
  'withdrawal',
  'transfer',
  'card_payment',
  'loan_payment',
  'deposit',
  'refund',
  'fee',
  'interest',
  'tax',
  'other',
] as const
export type MovementNature = (typeof MOVEMENT_NATURES)[number]

export const SourceMovementSchema = z
  .strictObject({
    /** Identificador que la fuente garantiza único, como el `FITID` de OFX. `null` si no trae uno. */
    externalId: z.string().min(1).max(120).nullable(),
    occurredOn: CalendarDateSchema,
    postedOn: CalendarDateSchema,
    /** Respecto de la cuenta. `out` saca dinero o aumenta la deuda; `in` lo contrario. */
    direction: z.enum(['in', 'out']),
    /** En la unidad de la cuenta. */
    amount: PositiveMoneySchema,
    /** Lo cobrado en el comercio, si fue en otra moneda y la fuente lo dice. */
    original: PositiveMoneySchema.nullable(),
    description: LabelSchema,
    nature: z.enum(MOVEMENT_NATURES),
    /**
     * Compra en cuotas. Con `whole`, `amount` es la compra completa. Con `one` es solo esa cuota, y `total` es la compra, o
     * `null` si la fuente no la informa: no se calcula multiplicando.
     */
    installment: z
      .discriminatedUnion('part', [
        z.strictObject({ part: z.literal('whole'), count: z.number().int().min(2).max(60) }),
        z
          .strictObject({
            part: z.literal('one'),
            number: z.number().int().min(1).max(60),
            count: z.number().int().min(2).max(60),
            total: PositiveMoneySchema.nullable(),
          })
          .refine(({ number, count }) => number <= count, { message: 'installment', path: ['number'] }),
      ])
      .nullable(),
    /** Dónde estaba en el documento, como `Hoja 1, fila 25`. */
    locator: z.string().min(1).max(60),
  })
  .refine((movement) => movement.occurredOn <= movement.postedOn, { message: 'posted_before', path: ['postedOn'] })
  .refine(({ original, amount }) => original === null || original.unit !== amount.unit, {
    message: 'same_unit',
    path: ['original'],
  })
  .refine(
    ({ installment, amount }) =>
      installment?.part !== 'one' || installment.total === null || installment.total.unit === amount.unit,
    { message: 'unit_mismatch', path: ['installment'] },
  )
export type SourceMovement = z.infer<typeof SourceMovementSchema>

/** Estado de cuenta tal como lo informa la fuente. Los importes son magnitudes: una deuda es positiva. */
export const SourceStatementSchema = StatementSchema.omit({ id: true })
  .refine(({ closingOn, dueOn }) => closingOn < dueOn, { message: 'due_before_closing', path: ['dueOn'] })
  .refine(
    ({ minimum, total }) =>
      minimum === null || (minimum.unit === total.unit && BigInt(minimum.minor) <= BigInt(total.minor)),
    { message: 'minimum', path: ['minimum'] },
  )
export type SourceStatement = z.infer<typeof SourceStatementSchema>

/** Cómo identifica la fuente a la cuenta. `ref` son a lo más sus últimos dígitos, nunca el número completo. */
export const SourceAccountSchema = z.strictObject({
  ref: z
    .string()
    .regex(/^[A-Za-z0-9*-]{1,8}$/)
    .nullable(),
  unit: z.enum(UNIT_CODES),
  products: z.array(z.enum(PRODUCT_KINDS)).min(1),
})
export type SourceAccount = z.infer<typeof SourceAccountSchema>

/** Los movimientos de una cuenta dentro de un documento. Uno solo puede traer varias, como una tarjeta en pesos y dólares. */
export const SourceSectionSchema = z
  .strictObject({
    account: SourceAccountSchema,
    period: z.strictObject({ from: CalendarDateSchema, to: CalendarDateSchema }).nullable(),
    /**
     * Las cifras inicial y final que los movimientos tienen que explicar, si la fuente las informa: el saldo natural de una
     * cuenta, o lo pendiente y el total a pagar de un estado de cuenta. Solo sirven para comprobar; no cambian ningún saldo.
     */
    opening: MoneySchema.nullable(),
    closing: MoneySchema.nullable(),
    statement: SourceStatementSchema.nullable(),
    movements: z.array(SourceMovementSchema).max(2_000),
  })
  .refine(
    ({ account: { unit }, opening, closing, statement, movements }) =>
      [opening, closing, statement?.total, statement?.minimum, ...movements.map((m) => m.amount)].every(
        (value) => value == null || value.unit === unit,
      ),
    { message: 'unit_mismatch' },
  )
  .refine(({ period }) => period === null || period.from <= period.to, { message: 'period', path: ['period'] })
export type SourceSection = z.infer<typeof SourceSectionSchema>

/** Algo que la persona debe saber antes de confirmar. Ninguna fila se omite sin un aviso. */
export const IMPORT_NOTICES = [
  /** Una fila parecía un movimiento y no se pudo leer. */
  'row_unreadable',
  /** Los movimientos no explican la diferencia entre el saldo inicial y el final. */
  'balance_mismatch',
  /** La fuente no trae con qué comprobar que los movimientos están completos. */
  'totals_missing',
  /** Hay una sección que este adaptador todavía no lee. */
  'section_unsupported',
] as const
export const ImportNoticeSchema = z.strictObject({
  code: z.enum(IMPORT_NOTICES),
  locator: z.string().max(60).nullable(),
})
export type ImportNotice = z.infer<typeof ImportNoticeSchema>

export const ParsedSourceSchema = z.strictObject({
  /** Cuándo lo emitió la fuente, si lo dice. */
  issuedOn: CalendarDateSchema.nullable(),
  sections: z.array(SourceSectionSchema).min(1).max(10),
  notices: z.array(ImportNoticeSchema).max(200),
})
export type ParsedSource = z.infer<typeof ParsedSourceSchema>

// Lo que se guarda.

/**
 * Lo que esperaba revisión: un movimiento o un estado de cuenta. `key` lo identifica dentro de su conexión, así que volver a
 * importar el mismo período no lo repite. La calcula el dominio.
 */
export const RecordContentSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('movement'), movement: SourceMovementSchema }),
  z.strictObject({ type: z.literal('statement'), statement: SourceStatementSchema }),
])
export type RecordContent = z.infer<typeof RecordContentSchema>

/**
 * De dónde viene una conexión: los archivos que sube la persona, un buzón o un proveedor. No es una institución, porque un
 * mismo buzón recibe avisos de varias. La base crea una por propietario, canal y proveedor la primera vez.
 */
const connection = { channel: z.enum(IMPORT_CHANNELS), provider: z.string().max(40).regex(SLUG) }
export const ConnectionRefSchema = z.strictObject(connection)
export type ConnectionRef = z.infer<typeof ConnectionRefSchema>

const origin = { institutionId: InstitutionIdSchema, sourceId: SourceIdSchema }

/**
 * Recibe un documento o un mensaje completo en una sola transacción: entra entero o no entra. RPC `receive_import`.
 *
 * - La identidad es conexión + `document.key` + `sourceId` + `adapterVersion`. Un adaptador corregido sube su versión y puede
 *   volver a leer el mismo archivo.
 * - Del mismo documento solo entran las secciones que no se habían recibido en un lote anterior, reconocidas por `account.ref` y `account.unit`:
 *   así se importa después una que se dejó fuera, salvo que otra del mismo documento se identifique igual. Otra vez la misma sección se omite entera, aunque venga con otra cuenta, que
 *   se corrige con `assign`. Si algo entra es un lote nuevo; si no, devuelve `replayed` sin escribir, tampoco el vínculo.
 * - Un registro cuya `key` ya existe en la conexión no se agrega ni se modifica, aunque esté descartado. Cuenta en `known`.
 * - `accountId: null` solo si se desconoce la cuenta: la base usa el vínculo guardado para esa institución, `ref` y unidad, y
 *   si no hay, el registro queda sin cuenta. Con `accountId` y `ref`, además guarda o reemplaza ese vínculo.
 * - Un vínculo con una cuenta cuyo producto no es uno de `account.products` no se usa: una cuenta y una tarjeta pueden terminar
 *   en los mismos dígitos. Si lleva a una cuenta cerrada sí se usa, y es la revisión la que impide registrar en ella.
 * - Con `accountId`, falla con `not_found` si la cuenta no existe, con `unit_mismatch` si su unidad es otra, con
 *   `account_closed` si está cerrada y con `invalid_input` si su producto no es uno de `account.products`.
 */
export const ReceiveImportRequestSchema = z
  .strictObject({
    connection: ConnectionRefSchema,
    ...origin,
    adapterVersion: z.number().int().min(1),
    document: z.strictObject({
      /** SHA-256 del archivo en hexadecimal, o el identificador del mensaje en su buzón. */
      key: z.string().min(1).max(100),
      name: LabelSchema,
      /** Cuándo lo emitió la fuente, si lo dice. */
      issuedOn: CalendarDateSchema.nullable(),
    }),
    sections: z
      .array(
        z.strictObject({
          account: SourceAccountSchema,
          accountId: AccountIdSchema.nullable(),
          records: z
            .array(z.strictObject({ key: z.string().min(1).max(200), content: RecordContentSchema }))
            .max(2_001),
        }),
      )
      .min(1)
      .max(10),
    notices: z.array(ImportNoticeSchema).max(200),
  })
  .refine(
    ({ sections }) => {
      const keys = sections.flatMap(({ records }) => records.map(({ key }) => key))
      return new Set(keys).size === keys.length
    },
    { message: 'duplicated_key', path: ['sections'] },
  )
export type ReceiveImportRequest = z.infer<typeof ReceiveImportRequestSchema>

export const ReceivedImportSchema = z.strictObject({
  outcome: z.enum(['created', 'replayed']),
  connectionId: z.uuid(),
  batchId: z.uuid(),
  /** Registros nuevos. En un `replayed`, los del primer lote de ese documento. */
  added: z.number().int().min(0),
  /**
   * Registros que ya existían. Si no es cero hay que mostrarlo: dos compras idénticas el mismo día, cada una en un documento
   * distinto, no se distinguen de un período repetido.
   */
  known: z.number().int().min(0),
})
export type ReceivedImport = z.infer<typeof ReceivedImportSchema>

/**
 * Situación de un registro:
 *
 * - `pending`: nadie decidió.
 * - `confirmed`: de él nació un asiento o un estado de cuenta. La base lo deduce: existe uno vigente con la clave
 *   `{ source: canal, connectionId, reference: recordReference(id, attempt) }`, también si se confirmó desde la cola de revisión.
 * - `linked`: es evidencia de un asiento que ya existía.
 * - `dismissed`: descartado.
 *
 * Si se revierte el asiento, o se descarta la revisión en que esperaba, el registro vuelve a `pending` con un intento nuevo.
 */
export const RECORD_STATES = ['pending', 'confirmed', 'linked', 'dismissed'] as const
export type RecordState = (typeof RECORD_STATES)[number]

/**
 * Referencia con que se registra lo que nace de un registro importado. `attempt` es el intento vigente de
 * `ImportRecordDetail`: uno revertido o descartado gasta su clave, y sin otra nueva el registro no se podría volver a
 * confirmar.
 *
 * Al escribir el asiento, la revisión o el estado de cuenta, la base comprueba que el registro sea del propietario y de esa
 * conexión, que siga pendiente y que la referencia sea la del intento vigente; si no, falla con `already_resolved`. Lo hace
 * antes de buscar una repetición, para no responder `replayed` sobre un asiento revertido. Repetir la confirmación vigente sí
 * devuelve `replayed`. Así confirmarlo y vincularlo a la vez no deja un hecho contado dos veces.
 *
 * Un asiento así tiene que tocar la cuenta del registro y no ser anterior a la apertura de ninguna de sus cuentas; si no, la
 * base falla con `invalid_input`. La cola de revisión permite corregir la operación, y también llega por ahí.
 */
export const recordReference = (recordId: string, attempt = 1) =>
  attempt === 1 ? `importado:${recordId}` : `importado:${recordId}:${attempt}`

export const ImportedRecordSchema = z
  .strictObject({
    id: z.uuid(),
    batchId: z.uuid(),
    ...origin,
    account: SourceAccountSchema,
    accountId: AccountIdSchema.nullable(),
    content: RecordContentSchema,
    state: z.enum(RECORD_STATES),
    /** El asiento que originó o que respalda. `null` si es un estado de cuenta o no está resuelto. */
    entryId: EntryIdSchema.nullable(),
    /** Si al confirmarlo faltó evidencia y la operación espera en la cola de revisión. */
    reviewId: z.uuid().nullable(),
  })
  .refine(({ state, entryId }) => entryId === null || state === 'confirmed' || state === 'linked', {
    message: 'entry_state',
    path: ['entryId'],
  })
export type ImportedRecord = z.infer<typeof ImportedRecordSchema>

/**
 * Decide un registro. RPC `resolve_import_record`. Repetir la misma decisión devuelve `replayed`; se conserva el historial.
 *
 * - `link` lo une a un asiento vigente que toca su cuenta y es de su unidad. Falla con `not_found`, con `already_reversed` o
 *   con `invalid_input`; y con `already_resolved` si ya está confirmado, unido a otro asiento o descartado, o si otro registro
 *   del mismo documento y la misma cuenta ya respalda ese asiento: dos filas iguales son dos hechos distintos.
 * - `assign` dice a qué cuenta corresponde, o corrige la que tenía. Solo si está pendiente; si no, falla con
 *   `already_resolved`. Falla con `not_found`, `unit_mismatch` o `account_closed` si la cuenta no sirve.
 * - `dismiss` lo descarta; falla con `already_resolved` si está confirmado o vinculado.
 * - `reopen` deja en `pending` uno vinculado o descartado. Uno confirmado se corrige revirtiendo su asiento.
 *
 * Ninguna acción escribe asientos.
 */
export const ResolveImportRecordRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('link'), recordId: z.uuid(), entryId: EntryIdSchema }),
  z.strictObject({ action: z.literal('assign'), recordId: z.uuid(), accountId: AccountIdSchema }),
  z.strictObject({ action: z.literal('dismiss'), recordId: z.uuid(), note: LabelSchema.nullable() }),
  z.strictObject({ action: z.literal('reopen'), recordId: z.uuid() }),
])
export type ResolveImportRecordRequest = z.infer<typeof ResolveImportRecordRequestSchema>

/** Un registro en cualquier situación, con la conexión que identifica lo que nace de él. RPC `get_import_record`. */
export const ImportRecordDetailSchema = z.strictObject({
  record: ImportedRecordSchema,
  connection: z.strictObject({ id: z.uuid(), channel: z.enum(IMPORT_CHANNELS) }),
  /**
   * Intento vigente: uno más los gastados, sea por un asiento revertido o por una revisión descartada. Mientras está
   * confirmado o espera en la cola de revisión es el de esa confirmación. Un estado de cuenta no se revierte: siempre es 1.
   */
  attempt: z.number().int().min(1),
})
export type ImportRecordDetail = z.infer<typeof ImportRecordDetailSchema>

export const ResolvedImportRecordSchema = z.strictObject({
  outcome: z.enum(['created', 'replayed']),
  recordId: z.uuid(),
  state: z.enum(RECORD_STATES),
})
export type ResolvedImportRecord = z.infer<typeof ResolvedImportRecordSchema>

/**
 * Dice a qué cuenta corresponde una identificación de la fuente. Rige para lo que llegue y completa los registros pendientes
 * de esa institución, `ref` y unidad que no tienen cuenta y admiten su producto. RPC `link_source_account`. Falla con
 * `not_found`, `unit_mismatch` o `account_closed`.
 */
export const LinkSourceAccountRequestSchema = z.strictObject({
  institutionId: InstitutionIdSchema,
  ref: SourceAccountSchema.shape.ref.unwrap(),
  unit: z.enum(UNIT_CODES),
  accountId: AccountIdSchema,
})
export type LinkSourceAccountRequest = z.infer<typeof LinkSourceAccountRequestSchema>
export const LinkedSourceAccountSchema = z.strictObject({
  accountId: AccountIdSchema,
  /** Registros pendientes que recibieron la cuenta. */
  updated: z.number().int().min(0),
})
export type LinkedSourceAccount = z.infer<typeof LinkedSourceAccountSchema>

// Reglas.

/**
 * Propone una categoría cuando la descripción contiene un texto, sin distinguir mayúsculas ni tildes. Solo propone: no
 * clasifica nada por sí sola. Se puede limitar a una institución, una cuenta o un sentido, y desactivar sin perderla.
 */
const rule = {
  contains: z.string().trim().min(3).max(60),
  direction: z.enum(['in', 'out']).nullable(),
  institutionId: InstitutionIdSchema.nullable(),
  accountId: AccountIdSchema.nullable(),
  categoryId: CategoryIdSchema,
  enabled: z.boolean(),
}
export const CategoryRuleSchema = z.strictObject({ id: z.uuid(), ...rule })
export type CategoryRule = z.infer<typeof CategoryRuleSchema>

/**
 * Crea una regla, o reemplaza la de `ruleId`. RPC `save_category_rule`. Falla con `invalid_input` si queda activa y su
 * categoría está archivada; desactivarla siempre se puede.
 */
export const SaveCategoryRuleRequestSchema = z.strictObject({
  idempotency: IdempotencyKeySchema,
  ruleId: z.uuid().nullable(),
  ...rule,
})
export type SaveCategoryRuleRequest = z.infer<typeof SaveCategoryRuleRequestSchema>
export const SavedCategoryRuleSchema = z.strictObject({ outcome: z.enum(['created', 'replayed']), ruleId: z.uuid() })
export type SavedCategoryRule = z.infer<typeof SavedCategoryRuleSchema>

// Sincronización incremental de un buzón o un proveedor.

/** Hasta dónde se leyó, en el lenguaje del proveedor. Opaco para Saldo. */
export const CursorSchema = z.string().min(1).max(8192)
/** Período que no se pudo leer. Queda visible: puede faltar información. */
export const SyncGapSchema = z
  .strictObject({ from: CalendarDateSchema, to: CalendarDateSchema })
  .refine(({ from, to }) => from <= to, { message: 'period', path: ['to'] })
export type SyncGap = z.infer<typeof SyncGapSchema>

/**
 * Toma el turno de una conexión. RPC `start_sync`. Mientras dura, otro intento falla con `sync_in_progress`; vence a los cinco
 * minutos, por si el proceso se interrumpe. Devuelve el punto de avance vigente.
 */
export const StartSyncRequestSchema = z.strictObject({ connection: ConnectionRefSchema })
export type StartSyncRequest = z.infer<typeof StartSyncRequestSchema>
export const StartedSyncSchema = z.strictObject({
  connectionId: z.uuid(),
  /** Identifica el turno y hay que devolverlo al terminar. */
  syncId: z.uuid(),
  /** `null` si nunca se completó una. */
  cursor: CursorSchema.nullable(),
  lastSyncedAt: InstantSchema.nullable(),
})
export type StartedSync = z.infer<typeof StartedSyncSchema>

const skipped = {
  /** Mensajes que ningún adaptador reconoció, como los personales. Solo el número: su contenido no se guarda. */
  ignored: z.number().int().min(0),
  /** Avisos de una institución conocida que no se pudieron leer. Puede faltar un movimiento, así que se muestra. */
  unreadable: z.number().int().min(0),
}

/**
 * Termina un turno. RPC `finish_sync`. Solo `completed` avanza el punto, y solo se envía cuando todo lo leído ya se recibió;
 * `failed` conserva el anterior, así que el próximo intento vuelve a leer y lo repetido se reconoce por su clave. Un turno
 * vencido todavía puede terminar, salvo que otro ya lo haya tomado: entonces falla con `stale_position` sin escribir.
 */
export const FinishSyncRequestSchema = z.discriminatedUnion('result', [
  z.strictObject({
    result: z.literal('completed'),
    syncId: z.uuid(),
    cursor: CursorSchema,
    gap: SyncGapSchema.nullable(),
    ...skipped,
  }),
  z.strictObject({
    result: z.literal('failed'),
    syncId: z.uuid(),
    reason: z.enum(['unavailable', 'unauthorized', 'rejected']),
  }),
])
export type FinishSyncRequest = z.infer<typeof FinishSyncRequestSchema>
export const FinishedSyncSchema = z.strictObject({ outcome: z.enum(['created', 'replayed']), connectionId: z.uuid() })
export type FinishedSync = z.infer<typeof FinishedSyncSchema>

export const ImportConnectionSchema = z.strictObject({
  id: z.uuid(),
  ...connection,
  /** Última sincronización completa. `null` en los archivos, que no se sincronizan. */
  lastSyncedAt: InstantSchema.nullable(),
  /** El intento más reciente, si falló o sigue en curso. Uno que venció sin terminar se informa como `unavailable`. */
  attempt: z
    .strictObject({
      startedAt: InstantSchema,
      state: z.enum(['running', 'unavailable', 'unauthorized', 'rejected']),
    })
    .nullable(),
  gaps: z.array(SyncGapSchema).max(20),
  /** De la última sincronización completa. */
  skipped: z.strictObject(skipped).nullable(),
})
export type ImportConnection = z.infer<typeof ImportConnectionSchema>

// Lo que se lee.

export const ImportBatchSchema = z.strictObject({
  id: z.uuid(),
  connectionId: z.uuid(),
  ...origin,
  name: LabelSchema,
  receivedAt: InstantSchema,
  notices: z.array(ImportNoticeSchema).max(200),
  /** Cuántos registros hay en cada situación. */
  records: z.record(z.enum(RECORD_STATES), z.number().int().min(0)),
})
export type ImportBatch = z.infer<typeof ImportBatchSchema>

/** Asiento vigente con el que podría conciliarse un registro. */
export const ReconcilableEntrySchema = z.strictObject({
  entryId: EntryIdSchema,
  kind: z.enum(ENTRY_KINDS).exclude(['opening', 'reversal']),
  occurredOn: CalendarDateSchema,
  postedOn: CalendarDateSchema,
  description: LabelSchema,
  /** Sus cuentas producto, con el importe en la unidad de cada una: negativo si salió dinero o aumentó la deuda. */
  legs: z
    .array(z.strictObject({ accountId: AccountIdSchema, amount: MoneySchema }))
    .min(1)
    .max(2),
  /** Cuotas de la compra, si tiene un plan vigente. */
  installments: z.number().int().min(2).max(60).nullable(),
  /** Documentos que ya lo respaldan, y en qué cuenta: los registros confirmados o vinculados. */
  evidence: z.array(z.strictObject({ batchId: z.uuid(), sourceId: SourceIdSchema, accountId: AccountIdSchema })),
})
export type ReconcilableEntry = z.infer<typeof ReconcilableEntrySchema>

/** Cuántos días alrededor de los registros pendientes se leen asientos. Una compra en cuotas se busca sin este límite. */
export const RECONCILE_DAYS = 10

/** Todo lo que necesita la revisión, en una sola instantánea. RPC `import_basis`, sin argumentos. */
export const ImportBasisSchema = z.strictObject({
  balanceCuts: z.array(BalanceCutSchema).optional(),
  today: CalendarDateSchema,
  connections: z.array(ImportConnectionSchema),
  /** Los últimos cincuenta, del más reciente al más antiguo. */
  batches: z.array(ImportBatchSchema).max(50),
  /** Pendientes, del más antiguo al más reciente. */
  pending: z.array(ImportedRecordSchema).max(500),
  /** Todos los pendientes, también los que no caben en `pending`. */
  pendingCount: z.number().int().min(0),
  /**
   * Asientos vigentes que tocan la cuenta de un pendiente, desde `RECONCILE_DAYS` días antes del primero hasta los mismos días
   * después del último, más toda compra con plan de cuotas en esas cuentas.
   */
  entries: z.array(ReconcilableEntrySchema),
  /** Todas las cuentas producto, también las cerradas. */
  accounts: z.array(
    z.strictObject({
      accountId: AccountIdSchema,
      productKind: z.enum(PRODUCT_KINDS),
      unit: z.enum(UNIT_CODES),
      openedOn: CalendarDateSchema,
      status: z.enum(['open', 'closed']),
    }),
  ),
  links: z.array(LinkSourceAccountRequestSchema),
  /** Una regla cuya categoría está archivada llega desactivada: no puede proponerla. */
  rules: z.array(CategoryRuleSchema),
})
export type ImportBasis = z.infer<typeof ImportBasisSchema>

// Lo que calcula el dominio para la revisión. Son propuestas: ninguna se aplica sin la persona.

export const MATCH_SIGNALS = ['date', 'description', 'installments'] as const

export const ImportProposalSchema = z.strictObject({
  recordId: z.uuid(),
  /** Asientos que podrían ser el mismo hecho, del más probable al menos. El importe, el sentido y la cuenta ya coinciden. */
  matches: z.array(
    z.strictObject({
      entryId: EntryIdSchema,
      /** `strong` solo si varias señales coinciden y no hay otro igual de probable. Tampoco se vincula sola. */
      strength: z.enum(['strong', 'possible']),
      signals: z.array(z.enum(MATCH_SIGNALS)),
    }),
  ),
  /** Otros pendientes de la misma cuenta, en otro documento, que podrían ser el mismo hecho. */
  duplicates: z.array(z.uuid()),
  /** Pendientes de otra cuenta propia que podrían ser el otro lado de una transferencia o de un pago. */
  counterparts: z.array(z.uuid()),
  /** Recurrencias o cuotas de créditos que podría pagar. */
  obligations: z.array(z.strictObject({ ref: ObligationRefSchema, exact: z.boolean() })),
  /** Qué sería si es nuevo. `null` si la fuente no permite proponerlo. */
  operation: z.enum(ENTRY_KINDS).exclude(['opening', 'reversal']).nullable(),
  /** Por la primera regla activa que coincide, de la más específica a la más general. */
  category: z.strictObject({ categoryId: CategoryIdSchema, ruleId: z.uuid() }).nullable(),
  /** Lo que impide confirmarlo tal como llegó. */
  blockers: z.array(
    z.enum([
      'account_missing',
      'account_closed',
      /** Anterior a la apertura de su cuenta, o de la otra si es un traspaso o un pago: el saldo inicial ya lo incluye y registrarlo lo contaría dos veces. */
      'before_opening',
      /** Es una cuota y no se sabe el total de la compra. */
      'installment_total_missing',
      /** Saldo todavía no registra esta operación, como un avance en efectivo o el interés de una tarjeta. */
      'operation_unsupported',
    ]),
  ),
})
export type ImportProposal = z.infer<typeof ImportProposalSchema>

export const IMPORT_RPC = {
  receive_import: { request: ReceiveImportRequestSchema, response: ReceivedImportSchema },
  resolve_import_record: { request: ResolveImportRecordRequestSchema, response: ResolvedImportRecordSchema },
  link_source_account: { request: LinkSourceAccountRequestSchema, response: LinkedSourceAccountSchema },
  save_category_rule: { request: SaveCategoryRuleRequestSchema, response: SavedCategoryRuleSchema },
  start_sync: { request: StartSyncRequestSchema, response: StartedSyncSchema },
  finish_sync: { request: FinishSyncRequestSchema, response: FinishedSyncSchema },
} as const
