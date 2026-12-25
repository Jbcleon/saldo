import {
  type CloseAccountRequest,
  CloseAccountRequestSchema,
  type ClosedAccount,
  fail,
  type OpenAccount,
  OpenAccountSchema,
  type OpenedAccount,
  type RecordBalanceCut,
  RecordBalanceCutSchema,
  type RecordedBalanceCut,
  type RecordOpening,
  RecordOpeningSchema,
  type Result,
} from '@/contracts'
import { buildLaterOpening, buildOpening } from '@/domain/ledger'
import { type Clock, rejectFuture } from './dates'
import type { LedgerReader, LedgerWriter } from './ports'
import { openingQuotes } from './quotes'

/**
 * Una apertura no tiene cola de revisión: si falta una cotización válida se informa, para que la persona aporte una o abra
 * la cuenta con saldo desconocido.
 */
const withoutReview = <T>(result: Result<T>): Result<T> =>
  !result.ok && result.error.code === 'review_required' ? fail('fx_quote_missing', result.error.detail) : result

/** Crea una cuenta. `openingBalance: null` es un saldo desconocido: no genera asiento ni se informa como cero. */
export async function openAccount(
  command: OpenAccount,
  { reader, ledger }: { reader: Pick<LedgerReader, 'quoteBasis'>; ledger: Pick<LedgerWriter, 'openAccount'> },
  now: Clock = () => new Date(),
): Promise<Result<OpenedAccount>> {
  const parsed = OpenAccountSchema.safeParse(command)
  if (!parsed.success) return fail('invalid_input')
  const account = parsed.data
  const future = rejectFuture([account.openedOn], now)
  if (future !== null) return future
  const basis = await reader.quoteBasis({ quotesOn: account.openedOn })
  if (!basis.ok) return basis
  const { bookUnit, officialQuotes } = basis.value
  const quotes = openingQuotes(account.fxQuotes, account.unit, basis.value)
  if (!quotes.ok) return quotes
  const request = buildOpening({ ...account, fxQuotes: quotes.value }, bookUnit, officialQuotes)
  return request.ok ? ledger.openAccount(request.value) : withoutReview(request)
}

/** Registra el saldo inicial de una cuenta que se abrió sin conocerlo. */
export async function recordOpening(
  command: RecordOpening,
  {
    reader,
    ledger,
  }: { reader: Pick<LedgerReader, 'account' | 'quoteBasis'>; ledger: Pick<LedgerWriter, 'recordOpening'> },
): Promise<Result<OpenedAccount>> {
  const parsed = RecordOpeningSchema.safeParse(command)
  if (!parsed.success) return fail('invalid_input')
  const detail = await reader.account(parsed.data.accountId)
  if (!detail.ok) return detail
  const basis = await reader.quoteBasis({ quotesOn: detail.value.openedOn })
  if (!basis.ok) return basis
  const { bookUnit, officialQuotes } = basis.value
  const quotes = openingQuotes(parsed.data.fxQuotes, detail.value.account.unit, basis.value)
  if (!quotes.ok) return quotes
  // No se comprueba aquí si ya está abierta: sería un error falso al repetir una apertura que sí se registró.
  const request = buildLaterOpening({ ...parsed.data, fxQuotes: quotes.value }, detail.value, bookUnit, officialQuotes)
  return request.ok ? ledger.recordOpening(request.value) : withoutReview(request)
}

/** Establece un saldo observado al corte sin sustituir ningún asiento previo. */
export async function recordBalanceCut(
  command: RecordBalanceCut,
  { ledger }: { ledger: Pick<LedgerWriter, 'recordBalanceCut'> },
  now: Clock = () => new Date(),
): Promise<Result<RecordedBalanceCut>> {
  const parsed = RecordBalanceCutSchema.safeParse(command)
  if (!parsed.success) return fail('invalid_input')
  return rejectFuture([parsed.data.through], now) ?? ledger.recordBalanceCut(parsed.data)
}

/** Cierra una cuenta con saldo conocido y en cero. Lo comprueba la base, con la cuenta bloqueada. */
export async function closeAccount(
  command: CloseAccountRequest,
  { ledger }: { ledger: Pick<LedgerWriter, 'closeAccount'> },
  now: Clock = () => new Date(),
): Promise<Result<ClosedAccount>> {
  const parsed = CloseAccountRequestSchema.safeParse(command)
  if (!parsed.success) return fail('invalid_input')
  return rejectFuture([parsed.data.closedOn], now) ?? ledger.closeAccount(parsed.data)
}
