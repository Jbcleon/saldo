import { z } from 'zod'
import type {
  CardStore,
  CategoryStore,
  ImportStore,
  LedgerReader,
  LedgerWriter,
  OverviewSource,
  PlanningStore,
  ReviewReader,
  ReviewWriter,
} from '@/application/ports'
import {
  AccountDetailSchema,
  AccountIdSchema,
  AccountSummarySchema,
  BalanceCutSchema,
  CARD_RPC,
  CATEGORY_RPC,
  CardBasisQuerySchema,
  CardBasisSchema,
  CategorySchema,
  ClassifyStatementExpenseSchema,
  EntryDetailSchema,
  EntryIdSchema,
  type ErrorCode,
  ErrorCodeSchema,
  ExpenseReportQuerySchema,
  ExpenseReportSchema,
  fail,
  GOAL_RPC,
  IMPORT_RPC,
  ImportBasisSchema,
  ImportRecordDetailSchema,
  JournalEntrySchema,
  LEDGER_RPC,
  LOAN_RPC,
  MovementPageSchema,
  MovementQuerySchema,
  OperationBasisQuerySchema,
  OperationBasisSchema,
  OverviewBasisSchema,
  ok,
  PLANNING_RPC,
  PlanningBasisSchema,
  PostedEntrySchema,
  QuoteBasisQuerySchema,
  QuoteBasisSchema,
  RECURRENCE_RPC,
  REVIEW_RPC,
  RecordedQuerySchema,
  type Result,
  ReviewItemSchema,
  ReviewPageSchema,
  ReviewQuerySchema,
  StatementExpenseGroupsSchema,
  StatementExpenseQuerySchema,
  StatementExpenseSchema,
  StatementHistoryPageSchema,
  StatementPeriodSchema,
  StatementTotalsSchema,
  TrendBasisSchema,
  TrendQuerySchema,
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
  list_balance_cuts: { request: z.strictObject({}), response: z.array(BalanceCutSchema) },
  list_accounts: { request: z.strictObject({}), response: z.array(AccountSummarySchema) },
  get_entry: { request: z.strictObject({ entryId: EntryIdSchema }), response: JournalEntrySchema },
  operation_basis: { request: OperationBasisQuerySchema, response: OperationBasisSchema },
  quote_basis: { request: QuoteBasisQuerySchema, response: QuoteBasisSchema },
  recorded_entry: { request: RecordedQuerySchema, response: PostedEntrySchema.nullable() },
  list_movements: { request: MovementQuerySchema, response: MovementPageSchema },
  list_categorized_statement_history: { request: MovementQuerySchema, response: StatementHistoryPageSchema },
  expense_report: { request: ExpenseReportQuerySchema, response: ExpenseReportSchema },
  get_statement_expense: { request: StatementExpenseQuerySchema, response: StatementExpenseSchema.nullable() },
  statement_expenses_by_category: { request: StatementPeriodSchema, response: StatementExpenseGroupsSchema },
  classify_statement_expense: { request: ClassifyStatementExpenseSchema, response: z.strictObject({}) },
  statement_history_totals: { request: StatementPeriodSchema, response: StatementTotalsSchema },
  get_account: { request: z.strictObject({ accountId: AccountIdSchema }), response: AccountDetailSchema },
  get_entry_detail: { request: z.strictObject({ entryId: EntryIdSchema }), response: EntryDetailSchema },
  overview_basis: { request: z.strictObject({}), response: OverviewBasisSchema },
  trend_basis: { request: TrendQuerySchema, response: TrendBasisSchema },
  list_reviews: { request: ReviewQuerySchema, response: ReviewPageSchema },
  get_review: { request: z.strictObject({ reviewId: z.uuid() }), response: ReviewItemSchema },
  card_basis: { request: CardBasisQuerySchema, response: z.array(CardBasisSchema) },
  list_categories: { request: z.strictObject({}), response: z.array(CategorySchema) },
  import_basis: { request: z.strictObject({ balanceCuts: z.literal(true).optional() }), response: ImportBasisSchema },
  get_import_record: { request: z.strictObject({ recordId: z.uuid() }), response: ImportRecordDetailSchema },
  planning_basis: { request: z.strictObject({}), response: PlanningBasisSchema },
} as const

const RPC = {
  ...LEDGER_RPC,
  ...REVIEW_RPC,
  ...CATEGORY_RPC,
  ...CARD_RPC,
  ...RECURRENCE_RPC,
  ...LOAN_RPC,
  ...GOAL_RPC,
  ...PLANNING_RPC,
  ...IMPORT_RPC,
  ...READ_RPC,
}

/** No reenvía el mensaje original: puede contener valores o nombres internos. */
function errorCodeOf({ message, code = '' }: RpcError): ErrorCode {
  const known = ErrorCodeSchema.safeParse(message)
  if (known.success) return known.data
  if (code === '42501') return 'unauthenticated'
  if (code === '22003') return 'out_of_range'
  return code.startsWith('22') || code.startsWith('23') ? 'invalid_input' : 'unavailable'
}

type Ledger = LedgerWriter &
  ReviewWriter &
  Omit<LedgerReader, 'overview' | 'trend'> &
  Required<Pick<LedgerWriter, 'classifyStatementExpense'>> &
  Required<
    Pick<
      LedgerReader,
      'expenseReport' | 'statementExpense' | 'statementExpensesByCategory' | 'statementHistory' | 'statementTotals'
    >
  > &
  OverviewSource & {
    readonly reviews: ReviewReader & ReviewWriter
    readonly categories: CategoryStore
    readonly cards: CardStore
    readonly planning: PlanningStore
    readonly imports: ImportStore
  }

/**
 * Adaptador de los puertos sobre las RPC. `overview` y `trend` no están incluidos: aplican reglas del dominio, y le
 * corresponden a la capa de aplicación a partir de `overviewBasis` y `trendBasis`.
 */
export function createLedger(client: RpcClient | (() => Promise<RpcClient>)): Ledger {
  async function call<N extends keyof typeof RPC>(
    name: N,
    input: unknown,
  ): Promise<Result<z.output<(typeof RPC)[N]['response']>>> {
    const request = RPC[name].request.safeParse(input)
    if (!request.success) return fail('invalid_input', request.error.issues[0]?.path.join('.') ?? '')
    // Resolver la sesión puede redirigir al acceso. Ese control de flujo no es un fallo del transporte RPC.
    const connected = typeof client === 'function' ? await client() : client
    try {
      const { data, error } = await connected.rpc(name, { request: request.data })
      if (error !== null) return fail(errorCodeOf(error))
      // Una respuesta que no cumple el contrato no se usa a medias.
      const response = RPC[name].response.safeParse(data)
      return response.success ? ok(response.data as z.output<(typeof RPC)[N]['response']>) : fail('unavailable', name)
    } catch {
      return fail('unavailable', name)
    }
  }

  const review: ReviewWriter = {
    enqueue: (request) => call('enqueue_review', request),
    resolve: (request) => call('resolve_review', request),
  }
  return {
    ...review,
    post: (request) => call('post_journal_entry', request),
    reverse: (request) => call('reverse_journal_entry', request),
    classify: (request) => call('classify_entry', request),
    openAccount: (request) => call('open_account', request),
    recordOpening: (request) => call('record_opening', request),
    recordBalanceCut: (request) => call('record_balance_cut', request),
    balanceCuts: () => call('list_balance_cuts', {}),
    deleteIsolatedAccount: (request) => call('delete_isolated_account', request),
    deleteUnusedAccount: (request) => call('delete_unused_account', request),
    closeAccount: (request) => call('close_account', request),
    accounts: () => call('list_accounts', {}),
    account: (accountId) => call('get_account', { accountId }),
    entry: (entryId) => call('get_entry', { entryId }),
    entryDetail: (entryId) => call('get_entry_detail', { entryId }),
    operationBasis: (query) => call('operation_basis', query),
    quoteBasis: (query) => call('quote_basis', query),
    recorded: (query) => call('recorded_entry', query),
    movements: (query) => call('list_movements', query),
    statementHistory: (query) => call('list_categorized_statement_history', query),
    statementExpense: (statementId) => call('get_statement_expense', { statementId }),
    expenseReport: (query) => call('expense_report', query),
    statementExpensesByCategory: (period) => call('statement_expenses_by_category', period),
    classifyStatementExpense: (request) => call('classify_statement_expense', request),
    statementTotals: (period) => call('statement_history_totals', period),
    overviewBasis: () => call('overview_basis', {}),
    trendBasis: (query) => call('trend_basis', query),
    reviews: {
      ...review,
      list: (query) => call('list_reviews', query),
      get: (reviewId) => call('get_review', { reviewId }),
    },
    cards: {
      basis: (query) => call('card_basis', query),
      setTerms: (request) => call('set_card_terms', request),
      recordStatement: (request) => call('record_statement', request),
      setInstallmentPlan: (request) => call('set_installment_plan', request),
      answerClosingPayment: (request) => call('answer_closing_payment', request),
    },
    planning: {
      basis: () => call('planning_basis', {}),
      saveRecurrence: (request) => call('save_recurrence', request),
      endRecurrence: (request) => call('end_recurrence', request),
      resolveOccurrence: (request) => call('resolve_occurrence', request),
      saveGoal: (request) => call('save_goal', request),
      setGoalStatus: (request) => call('set_goal_status', request),
      setReserve: (request) => call('set_reserve', request),
      setLoanSchedule: (request) => call('set_loan_schedule', request),
      settleLoanInstallment: (request) => call('settle_loan_installment', request),
      setHorizon: (request) => call('set_planning_horizon', request),
    },
    imports: {
      basis: () => call('import_basis', { balanceCuts: true }),
      record: (recordId) => call('get_import_record', { recordId }),
      receive: (request) => call('receive_import', request),
      resolve: (request) => call('resolve_import_record', request),
      linkAccount: (request) => call('link_source_account', request),
      saveRule: (request) => call('save_category_rule', request),
      startSync: (request) => call('start_sync', request),
      finishSync: (request) => call('finish_sync', request),
    },
    categories: {
      list: () => call('list_categories', {}),
      create: (request) => call('create_category', request),
      rename: (request) => call('rename_category', request),
      archive: (request) => call('archive_category', request),
    },
  }
}
