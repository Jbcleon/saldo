import type {
  AccountDetail,
  AccountId,
  AccountSummary,
  AnswerClosingPaymentRequest,
  AnsweredClosingPayment,
  ArchiveCategoryRequest,
  BalanceCut,
  CardBasis,
  CardBasisQuery,
  Category,
  ClassifyEntryRequest,
  ClassifyStatementExpense,
  CloseAccountRequest,
  ClosedAccount,
  CreateCategoryRequest,
  DeleteUnusedAccountRequest,
  EndRecurrenceRequest,
  EntryDetail,
  ExpenseReport,
  ExpenseReportQuery,
  FinishedSync,
  FinishSyncRequest,
  ImportBasis,
  ImportRecordDetail,
  JournalEntry,
  LinkedSourceAccount,
  LinkSourceAccountRequest,
  MovementPage,
  MovementQuery,
  OpenAccountRequest,
  OpenedAccount,
  OperationBasis,
  OperationBasisQuery,
  Overview,
  OverviewBasis,
  PeriodResult,
  PlanningBasis,
  PostEntryRequest,
  PostedEntry,
  QueuedReview,
  QuoteBasis,
  QuoteBasisQuery,
  ReceivedImport,
  ReceiveImportRequest,
  RecordBalanceCut,
  RecordedBalanceCut,
  RecordedQuery,
  RecordedStatement,
  RecordOpeningRequest,
  RecordStatementRequest,
  RenameCategoryRequest,
  ResolvedImportRecord,
  ResolvedReview,
  ResolveImportRecordRequest,
  ResolveOccurrenceRequest,
  ResolveReviewRequest,
  Result,
  ReverseEntryRequest,
  ReviewItem,
  ReviewOperationRequest,
  ReviewPage,
  ReviewQuery,
  SaveCategoryRuleRequest,
  SavedCardTerms,
  SavedCategoryRule,
  SavedGoal,
  SavedInstallmentPlan,
  SavedLoanSchedule,
  SavedPlanningHorizon,
  SavedRecurrence,
  SaveGoalRequest,
  SaveRecurrenceRequest,
  SetCardTermsRequest,
  SetGoalStatusRequest,
  SetInstallmentPlanRequest,
  SetLoanScheduleRequest,
  SetPlanningHorizonRequest,
  SetReserveRequest,
  SettleLoanInstallmentRequest,
  StartedSync,
  StartSyncRequest,
  StatementExpense,
  StatementExpenseGroups,
  StatementHistoryPage,
  StatementPeriod,
  StatementTotals,
  TrendBasis,
  TrendQuery,
} from '@/contracts'

/**
 * Única vía de escritura contable. Cada método es una transacción, con el propietario tomado de la sesión.
 * El adaptador real llama a las RPC de `LEDGER_RPC`; los mocks respetan la misma idempotencia.
 */
export interface LedgerWriter {
  classifyStatementExpense?(request: ClassifyStatementExpense): Promise<Result<Record<string, never>>>
  post(request: PostEntryRequest): Promise<Result<PostedEntry>>
  reverse(request: ReverseEntryRequest): Promise<Result<PostedEntry>>
  classify(request: ClassifyEntryRequest): Promise<Result<PostedEntry>>
  openAccount(request: OpenAccountRequest): Promise<Result<OpenedAccount>>
  recordOpening(request: RecordOpeningRequest): Promise<Result<OpenedAccount>>
  recordBalanceCut(request: RecordBalanceCut): Promise<Result<RecordedBalanceCut>>
  deleteIsolatedAccount(request: DeleteUnusedAccountRequest): Promise<Result<ClosedAccount>>
  deleteUnusedAccount(request: DeleteUnusedAccountRequest): Promise<Result<ClosedAccount>>
  closeAccount(request: CloseAccountRequest): Promise<Result<ClosedAccount>>
}

export interface LedgerReader {
  accounts(): Promise<Result<AccountSummary[]>>
  account(id: AccountId): Promise<Result<AccountDetail>>
  balanceCuts(): Promise<Result<BalanceCut[]>>
  entry(id: JournalEntry['id']): Promise<Result<JournalEntry>>
  entryDetail(id: JournalEntry['id']): Promise<Result<EntryDetail>>
  /** `not_found` si falta alguna cuenta o el asiento, o si son de otro propietario. */
  operationBasis(query: OperationBasisQuery): Promise<Result<OperationBasis>>
  quoteBasis(query: QuoteBasisQuery): Promise<Result<QuoteBasis>>
  /**
   * Asiento ya registrado con esa clave, con `outcome: 'replayed'`, o `null`. Usa la misma huella que
   * `LedgerWriter.post`: si la clave existe con otro contenido, falla con `idempotency_conflict`.
   */
  recorded(query: RecordedQuery): Promise<Result<PostedEntry | null>>
  movements(query: MovementQuery): Promise<Result<MovementPage>>
  statementHistory?(query: MovementQuery): Promise<Result<StatementHistoryPage>>
  expenseReport?(query: ExpenseReportQuery): Promise<Result<ExpenseReport>>
  statementExpense?(statementId: string): Promise<Result<StatementExpense | null>>
  statementExpensesByCategory?(period: StatementPeriod): Promise<Result<StatementExpenseGroups>>
  statementTotals?(period: StatementPeriod): Promise<Result<StatementTotals>>
  overview(): Promise<Result<Overview>>
  /** Resultado de cada uno de los últimos meses, del más antiguo al actual. */
  trend(query: TrendQuery): Promise<Result<PeriodResult[]>>
}

/** No escribe partidas. Una reejecución de la misma intención devuelve la revisión original. */
export interface ReviewWriter {
  enqueue(request: ReviewOperationRequest): Promise<Result<QueuedReview>>
  resolve(request: ResolveReviewRequest): Promise<Result<ResolvedReview>>
}

export interface ReviewReader {
  /** Solo pendientes. */
  list(query: ReviewQuery): Promise<Result<ReviewPage>>
  /** En cualquier estado; `not_found` si no existe o es de otro propietario. */
  get(id: ReviewItem['id']): Promise<Result<ReviewItem>>
}

/** Las categorías no son contables: cambiarlas nunca toca asientos. */
export interface CategoryStore {
  /** Todas, también las archivadas: un movimiento antiguo puede usarlas. */
  list(): Promise<Result<Category[]>>
  create(request: CreateCategoryRequest): Promise<Result<Category>>
  rename(request: RenameCategoryRequest): Promise<Result<Category>>
  archive(request: ArchiveCategoryRequest): Promise<Result<Category>>
}

/** Condiciones, estados de cuenta y cuotas. No escribe asientos; las compras y los pagos van por `LedgerWriter`. */
export interface CardStore {
  basis(query: CardBasisQuery): Promise<Result<CardBasis[]>>
  setTerms(request: SetCardTermsRequest): Promise<Result<SavedCardTerms>>
  recordStatement(request: RecordStatementRequest): Promise<Result<RecordedStatement>>
  setInstallmentPlan(request: SetInstallmentPlanRequest): Promise<Result<SavedInstallmentPlan>>
  answerClosingPayment(request: AnswerClosingPaymentRequest): Promise<Result<AnsweredClosingPayment>>
}

/**
 * Recurrencias, calendarios de créditos, metas y reservas. No escribe asientos: una expectativa nunca mueve dinero, y el
 * pago real va por `LedgerWriter`.
 */
export interface PlanningStore {
  basis(): Promise<Result<PlanningBasis>>
  setHorizon(request: SetPlanningHorizonRequest): Promise<Result<SavedPlanningHorizon>>
  saveRecurrence(request: SaveRecurrenceRequest): Promise<Result<SavedRecurrence>>
  endRecurrence(request: EndRecurrenceRequest): Promise<Result<SavedRecurrence>>
  resolveOccurrence(request: ResolveOccurrenceRequest): Promise<Result<SavedRecurrence>>
  setLoanSchedule(request: SetLoanScheduleRequest): Promise<Result<SavedLoanSchedule>>
  settleLoanInstallment(request: SettleLoanInstallmentRequest): Promise<Result<SavedLoanSchedule>>
  saveGoal(request: SaveGoalRequest): Promise<Result<SavedGoal>>
  setGoalStatus(request: SetGoalStatusRequest): Promise<Result<SavedGoal>>
  setReserve(request: SetReserveRequest): Promise<Result<SavedGoal>>
}

/** Lo recibido de fuentes externas. No escribe asientos: lo que se confirma va por `LedgerWriter`. */
export interface ImportStore {
  basis(): Promise<Result<ImportBasis>>
  /** En cualquier situación; `not_found` si no existe o es de otro propietario. */
  record(id: string): Promise<Result<ImportRecordDetail>>
  receive(request: ReceiveImportRequest): Promise<Result<ReceivedImport>>
  resolve(request: ResolveImportRecordRequest): Promise<Result<ResolvedImportRecord>>
  linkAccount(request: LinkSourceAccountRequest): Promise<Result<LinkedSourceAccount>>
  saveRule(request: SaveCategoryRuleRequest): Promise<Result<SavedCategoryRule>>
  startSync(request: StartSyncRequest): Promise<Result<StartedSync>>
  finishSync(request: FinishSyncRequest): Promise<Result<FinishedSync>>
}

/** Lecturas con las que la aplicación calcula `LedgerReader.overview` y `LedgerReader.trend`. */
export interface OverviewSource {
  overviewBasis(): Promise<Result<OverviewBasis>>
  trendBasis(query: TrendQuery): Promise<Result<TrendBasis>>
}

/** Todo lo que una pantalla o una acción recibe, ya ligado al propietario de la sesión. */
export interface SaldoSession {
  readonly reader: LedgerReader
  readonly ledger: LedgerWriter
  readonly reviews: ReviewReader & ReviewWriter
  readonly categories: CategoryStore
  readonly cards: CardStore
  readonly planning: PlanningStore
  readonly imports: ImportStore
}
