import { z } from 'zod'
import type { LedgerReader, LedgerWriter, ReviewWriter } from '@/application/ports'
import {
  AccountSummarySchema,
  EntryIdSchema,
  type ErrorCode,
  ErrorCodeSchema,
  fail,
  JournalEntrySchema,
  LEDGER_RPC,
  MovementPageSchema,
  MovementQuerySchema,
  OperationBasisQuerySchema,
  OperationBasisSchema,
  ok,
  PostedEntrySchema,
  QueuedReviewSchema,
  RecordedQuerySchema,
  type Result,
  ReviewOperationRequestSchema,
} from '@/contracts'

/** Error de la Data API: `code` es el SQLSTATE y `message` el código estable que lanza la RPC. */
export type RpcError = { readonly message: string; readonly code?: string | undefined }

/**
 * Lo único que el adaptador necesita de un cliente: llamar a una función con la sesión del usuario. Así no depende del
 * SDK y las pruebas usan PostgreSQL directamente.
 */
export interface RpcClient {
  rpc(name: string, args: { request: unknown }): PromiseLike<{ data: unknown; error: RpcError | null }>
}

/** Lecturas del ledger. Reciben un `jsonb` llamado `request`, igual que los comandos. */
const READ_RPC = {
  list_accounts: { request: z.strictObject({}), response: z.array(AccountSummarySchema) },
  get_entry: { request: z.strictObject({ entryId: EntryIdSchema }), response: JournalEntrySchema },
  operation_basis: { request: OperationBasisQuerySchema, response: OperationBasisSchema },
  recorded_entry: { request: RecordedQuerySchema, response: PostedEntrySchema.nullable() },
  list_movements: { request: MovementQuerySchema, response: MovementPageSchema },
} as const

const REVIEW_RPC = { enqueue_review: { request: ReviewOperationRequestSchema, response: QueuedReviewSchema } } as const

const RPC = { ...LEDGER_RPC, ...REVIEW_RPC, ...READ_RPC }

/** No reenvía el mensaje original: puede contener valores o nombres internos. */
function errorCodeOf({ message, code = '' }: RpcError): ErrorCode {
  const known = ErrorCodeSchema.safeParse(message)
  if (known.success) return known.data
  if (code === '42501') return 'unauthenticated'
  if (code === '22003') return 'out_of_range'
  return code.startsWith('22') || code.startsWith('23') ? 'invalid_input' : 'unavailable'
}

/**
 * Adaptador de los puertos sobre las RPC. `overview` no está incluido: combina saldos, tasas y reglas del dominio, y le
 * corresponde a la capa de aplicación.
 */
export function createLedger(client: RpcClient): LedgerWriter & ReviewWriter & Omit<LedgerReader, 'overview'> {
  async function call<N extends keyof typeof RPC>(
    name: N,
    input: unknown,
  ): Promise<Result<z.output<(typeof RPC)[N]['response']>>> {
    const request = RPC[name].request.safeParse(input)
    if (!request.success) return fail('invalid_input', request.error.issues[0]?.path.join('.') ?? '')
    try {
      const { data, error } = await client.rpc(name, { request: request.data })
      if (error !== null) return fail(errorCodeOf(error))
      // Una respuesta que no cumple el contrato no se usa a medias.
      const response = RPC[name].response.safeParse(data)
      return response.success ? ok(response.data as z.output<(typeof RPC)[N]['response']>) : fail('unavailable', name)
    } catch {
      return fail('unavailable', name)
    }
  }

  return {
    post: (request) => call('post_journal_entry', request),
    reverse: (request) => call('reverse_journal_entry', request),
    classify: (request) => call('classify_entry', request),
    openAccount: (request) => call('open_account', request),
    enqueue: (request) => call('enqueue_review', request),
    accounts: () => call('list_accounts', {}),
    entry: (entryId) => call('get_entry', { entryId }),
    operationBasis: (query) => call('operation_basis', query),
    recorded: (query) => call('recorded_entry', query),
    movements: (query) => call('list_movements', query),
  }
}
