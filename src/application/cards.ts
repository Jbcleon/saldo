import {
  type AccountId,
  type AnswerClosingPaymentRequest,
  AnswerClosingPaymentRequestSchema,
  type AnsweredClosingPayment,
  type CardSummary,
  fail,
  type IdempotencyKey,
  ok,
  type RecordedStatement,
  type RecordOperation,
  type RecordStatementRequest,
  RecordStatementRequestSchema,
  type Result,
  type SavedCardTerms,
  type SavedInstallmentPlan,
  type SetCardTermsRequest,
  SetCardTermsRequestSchema,
  type SetInstallmentPlanRequest,
  SetInstallmentPlanRequestSchema,
  type Split,
} from '@/contracts'
import { cardSummary } from '@/domain/credit'
import { type Clock, rejectFuture } from './dates'
import type { CardStore } from './ports'
import { derivedKey, type MovementOutcome, recordMovement } from './record-operation'

type Store<K extends keyof CardStore> = { cards: Pick<CardStore, K> }

/** Situación de una tarjeta o de todas, con `accountId: null`. */
export async function readCards(
  accountId: AccountId | null,
  { cards }: Store<'basis'>,
): Promise<Result<CardSummary[]>> {
  const read = await cards.basis({ accountId })
  if (!read.ok) return read
  const summaries: CardSummary[] = []
  for (const basis of read.value) {
    const summary = cardSummary(basis)
    if (!summary.ok) return summary
    summaries.push(summary.value)
  }
  return ok(summaries)
}

/** Cambia el cupo o las fechas desde un día. Puede ser futuro: el emisor suele avisar antes. */
export async function setCardTerms(
  command: SetCardTermsRequest,
  { cards }: Store<'setTerms'>,
): Promise<Result<SavedCardTerms>> {
  const parsed = SetCardTermsRequestSchema.safeParse(command)
  return parsed.success ? cards.setTerms(parsed.data) : fail('invalid_input')
}

/** Guarda lo que facturó el emisor. No crea compras ni cambia la deuda. */
export async function recordStatement(
  command: RecordStatementRequest,
  { cards }: Store<'recordStatement'>,
  now: Clock = () => new Date(),
): Promise<Result<RecordedStatement>> {
  const parsed = RecordStatementRequestSchema.safeParse(command)
  if (!parsed.success) return fail('invalid_input')
  return rejectFuture([parsed.data.closingOn], now) ?? cards.recordStatement(parsed.data)
}

export async function setInstallmentPlan(
  command: SetInstallmentPlanRequest,
  { cards }: Store<'setInstallmentPlan'>,
): Promise<Result<SavedInstallmentPlan>> {
  const parsed = SetInstallmentPlanRequestSchema.safeParse(command)
  return parsed.success ? cards.setInstallmentPlan(parsed.data) : fail('invalid_input')
}

/** Indica si el estado de cuenta ya incluía un pago hecho el día del cierre. */
export async function answerClosingPayment(
  command: AnswerClosingPaymentRequest,
  { cards }: Store<'answerClosingPayment'>,
): Promise<Result<AnsweredClosingPayment>> {
  const parsed = AnswerClosingPaymentRequestSchema.safeParse(command)
  return parsed.success ? cards.answerClosingPayment(parsed.data) : fail('invalid_input')
}

const installmentsKey = (key: IdempotencyKey) => derivedKey(key, 'cuotas')

/**
 * Compra con tarjeta en cuotas sin interés: un solo gasto por el total y, aparte, en cuántas cuotas se cobra. Es seguro
 * repetirla completa. `installments` informa por separado: la compra queda registrada aunque guardar las cuotas falle.
 */
export async function recordInstallmentPurchase(
  {
    operation,
    splits,
    count,
    firstClosingOn,
  }: {
    operation: Extract<RecordOperation, { type: 'expense' | 'income' }>
    splits: readonly Split[]
  } & Pick<SetInstallmentPlanRequest, 'count' | 'firstClosingOn'>,
  { cards, ...ports }: Store<'setInstallmentPlan'> & Parameters<typeof recordMovement>[1],
  now?: Clock,
): Promise<Result<MovementOutcome & { installments: Result<SavedInstallmentPlan> | null }>> {
  // Antes de registrar el gasto: un plan imposible no debe dejar la compra a medias.
  if (operation.type !== 'expense' || count < 2 || firstClosingOn < operation.postedOn) {
    return fail('invalid_input', 'installments')
  }
  const movement = await recordMovement({ operation, splits }, ports, now)
  if (!movement.ok) return movement
  if (movement.value.state === 'needs_review') return ok({ ...movement.value, installments: null })
  const { entryId } = movement.value.posted
  const idempotency = installmentsKey(operation.idempotency)
  const installments = await setInstallmentPlan(
    { idempotency, entryId, count, interest: 'none', firstClosingOn },
    { cards },
  )
  return ok({ ...movement.value, installments })
}
