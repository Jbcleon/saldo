import type {
  AccountSummary,
  ClassifyEntryRequest,
  JournalEntry,
  MovementPage,
  MovementQuery,
  OpenAccountRequest,
  OpenedAccount,
  Overview,
  PostEntryRequest,
  PostedEntry,
  Result,
  ReverseEntryRequest,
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
  movements(query: MovementQuery): Promise<Result<MovementPage>>
  overview(): Promise<Result<Overview>>
}
