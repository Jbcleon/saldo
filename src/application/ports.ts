import type {
  AccountSummary,
  ClassifyEntryRequest,
  JournalEntry,
  MovementPage,
  MovementQuery,
  OpenAccountRequest,
  OpenedAccount,
  OperationBasis,
  OperationBasisQuery,
  Overview,
  PostEntryRequest,
  PostedEntry,
  QueuedReview,
  RecordedQuery,
  Result,
  ReverseEntryRequest,
  ReviewOperationRequest,
} from '@/contracts'

/**
 * Única vía de escritura contable. Cada método es una transacción, con el propietario tomado de la sesión.
 * El adaptador real llama a las RPC de `LEDGER_RPC`; los mocks respetan la misma idempotencia.
 */
export interface LedgerWriter {
  post(request: PostEntryRequest): Promise<Result<PostedEntry>>
  reverse(request: ReverseEntryRequest): Promise<Result<PostedEntry>>
  classify(request: ClassifyEntryRequest): Promise<Result<PostedEntry>>
  openAccount(request: OpenAccountRequest): Promise<Result<OpenedAccount>>
}

export interface LedgerReader {
  accounts(): Promise<Result<AccountSummary[]>>
  entry(id: JournalEntry['id']): Promise<Result<JournalEntry>>
  /** `not_found` si falta alguna cuenta o el asiento, o si son de otro propietario. */
  operationBasis(query: OperationBasisQuery): Promise<Result<OperationBasis>>
  /**
   * Asiento ya registrado con esa clave, con `outcome: 'replayed'`, o `null`. Usa la misma huella que
   * `LedgerWriter.post`: si la clave existe con otro contenido, falla con `idempotency_conflict`.
   */
  recorded(query: RecordedQuery): Promise<Result<PostedEntry | null>>
  movements(query: MovementQuery): Promise<Result<MovementPage>>
  overview(): Promise<Result<Overview>>
}

/** No escribe partidas. Una reejecución de la misma intención devuelve la revisión original. */
export interface ReviewWriter {
  enqueue(request: ReviewOperationRequest): Promise<Result<QueuedReview>>
}
