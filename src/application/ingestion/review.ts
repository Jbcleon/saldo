import {
  type AccountId,
  type EntryId,
  fail,
  type IdempotencyKey,
  type ImportBasis,
  type ImportedRecord,
  type ImportProposal,
  type ImportRecordDetail,
  type Money,
  type ObligationRef,
  ok,
  type RecordedStatement,
  type RecordOperation,
  type ResolvedImportRecord,
  type Result,
  recordReference,
  type SavedInstallmentPlan,
  type SavedLoanSchedule,
  type SavedRecurrence,
  type SetInstallmentPlanRequest,
  type Split,
} from '@/contracts'
import { proposeAll } from '@/domain/reconciliation'
import { recordInstallmentPurchase, recordStatement } from '../cards'
import type { Clock } from '../dates'
import { payLoanInstallment } from '../loans'
import { resolveOccurrence } from '../planning'
import type { CardStore, ImportStore, PlanningStore, SaldoSession } from '../ports'
import { derivedKey, type MovementOutcome, recordMovement } from '../record-operation'

/** Los pendientes con lo que se propone para cada uno. */
export async function readImports({
  imports,
  planning,
}: {
  imports: Pick<ImportStore, 'basis'>
  planning: Pick<PlanningStore, 'basis'>
}): Promise<Result<{ basis: ImportBasis; proposals: ImportProposal[] }>> {
  const [basis, plans] = await Promise.all([imports.basis(), planning.basis()])
  if (!basis.ok) return basis
  if (!plans.ok) return plans
  return ok({ basis: basis.value, proposals: proposeAll(basis.value, plans.value) })
}

type Distribute<T> = T extends RecordOperation ? Omit<T, 'idempotency'> : never
/** Una operación tal como la dejó la persona al revisar. La clave sale del registro, nunca de quien confirma. */
export type ReviewedOperation = Distribute<RecordOperation>

export type ConfirmRecord = {
  readonly recordId: ImportedRecord['id']
  readonly operation: ReviewedOperation
  readonly splits: readonly Split[]
  /** Si fue una compra en cuotas sin interés. */
  readonly installments: Pick<SetInstallmentPlanRequest, 'count' | 'firstClosingOn'> | null
  /** La recurrencia o la cuota de un crédito que cumple. Una cuota trae su desglose del calendario. */
  readonly obligation: ObligationRef | null
  /** Otros pendientes del mismo hecho, como el otro lado de una transferencia. */
  readonly also: readonly ImportedRecord['id'][]
}

/**
 * Cada paso posterior al asiento informa por separado: el movimiento queda registrado aunque uno falle, y repetir la
 * confirmación completa los termina sin duplicar nada.
 */
export type ConfirmedRecord = MovementOutcome & {
  readonly installments: Result<SavedInstallmentPlan> | null
  readonly obligation: Result<SavedRecurrence | SavedLoanSchedule> | null
  readonly also: readonly { readonly recordId: string; readonly result: Result<ResolvedImportRecord> }[]
}

type Ports = Pick<SaldoSession, 'reader' | 'ledger' | 'reviews' | 'categories' | 'cards' | 'planning' | 'imports'>

const keyOf = ({ record, connection, attempt }: ImportRecordDetail): IdempotencyKey => ({
  source: connection.channel,
  connectionId: connection.id,
  reference: recordReference(record.id, attempt),
})

const accountsOf = (operation: ReviewedOperation): AccountId[] =>
  'fromAccountId' in operation ? [operation.fromAccountId, operation.toAccountId] : [operation.accountId]

/**
 * Comprueba que se puede registrar algo a partir de un pendiente. La operación tiene que tocar la cuenta de donde vino: si
 * no, el registro respaldaría un asiento con el que no tiene relación.
 */
function checkConfirmable(
  { record }: ImportRecordDetail,
  operation: ReviewedOperation,
  basis: ImportBasis,
): Result<never> | null {
  if (record.content.type !== 'movement') return fail('invalid_input', 'record')
  if (record.state === 'linked' || record.state === 'dismissed') return fail('already_resolved')
  if (record.accountId === null || !accountsOf(operation).includes(record.accountId)) {
    return fail('invalid_input', 'account')
  }
  const touched = new Set(accountsOf(operation))
  // El saldo inicial ya incluye lo anterior: registrarlo desde un documento lo contaría dos veces, en cualquiera de sus cuentas.
  return basis.accounts.some(({ accountId, openedOn }) => touched.has(accountId) && operation.postedOn < openedOn)
    ? fail('invalid_input', 'before_opening')
    : null
}

type Registered = MovementOutcome & Pick<ConfirmedRecord, 'installments' | 'obligation'>

async function register(
  idempotency: IdempotencyKey,
  { operation, splits, installments, obligation }: ConfirmRecord,
  { reader, ledger, reviews, categories, cards, planning }: Ports,
  now?: Clock,
): Promise<Result<Registered>> {
  const ports = { reader, ledger, review: reviews, categories }
  const command = { ...operation, idempotency } as RecordOperation
  if (obligation?.kind === 'loan') {
    if (command.type !== 'debt_payment' || command.toAccountId !== obligation.accountId) {
      return fail('invalid_input', 'obligation')
    }
    const { fromAccountId, amountOut, fee, occurredOn, postedOn, description } = command
    const { accountId, number } = obligation
    const paid = await payLoanInstallment(
      {
        ...{ idempotency, accountId, number, fromAccountId, paid: amountOut as Money, fee },
        ...{ breakdown: null, occurredOn, postedOn, description },
      },
      { ...ports, planning },
      now,
    )
    if (!paid.ok) return paid
    const { settlement, ...outcome } = paid.value
    return ok(
      outcome.state === 'posted'
        ? { ...outcome, classification: null, installments: null, obligation: settlement }
        : { ...outcome, installments: null, obligation: null },
    )
  }
  if (installments !== null) {
    if (command.type !== 'expense') return fail('invalid_input', 'installments')
    const bought = await recordInstallmentPurchase(
      { operation: command, splits, ...installments },
      { ...ports, cards },
      now,
    )
    return bought.ok ? ok({ ...bought.value, obligation: null }) : bought
  }
  const moved = await recordMovement({ operation: command, splits }, ports, now)
  return moved.ok ? ok({ ...moved.value, installments: null, obligation: null }) : moved
}

/** Registra un pendiente como un movimiento nuevo, con lo que la persona revisó o corrigió. Es seguro repetirlo completo. */
export async function confirmRecord(
  command: ConfirmRecord,
  ports: Ports,
  now?: Clock,
): Promise<Result<ConfirmedRecord>> {
  const { imports, planning } = ports
  const [detail, basis] = await Promise.all([imports.record(command.recordId), imports.basis()])
  if (!detail.ok) return detail
  if (!basis.ok) return basis
  const invalid = checkConfirmable(detail.value, command.operation, basis.value)
  if (invalid !== null) return invalid
  const idempotency = keyOf(detail.value)
  const registered = await register(idempotency, command, ports, now)
  if (!registered.ok) return registered
  if (registered.value.state === 'needs_review') return ok({ ...registered.value, also: [] })

  const { entryId } = registered.value.posted
  let { obligation } = registered.value
  if (command.obligation?.kind === 'recurrence') {
    const { recurrenceId, expectedOn } = command.obligation
    obligation = await resolveOccurrence(
      {
        ...{ idempotency: derivedKey(idempotency, 'ocurrencia'), recurrenceId, expectedOn },
        resolution: { state: 'settled', entryId },
      },
      { planning },
    )
  }
  const also = []
  for (const recordId of command.also) also.push({ recordId, result: await linkRecord({ recordId, entryId }, ports) })
  return ok({ ...registered.value, obligation, also })
}

/** Une un pendiente con un asiento que ya existe. No cambia el asiento: le agrega un respaldo. */
export const linkRecord = (
  { recordId, entryId }: { recordId: ImportedRecord['id']; entryId: EntryId },
  { imports }: { imports: Pick<ImportStore, 'resolve'> },
): Promise<Result<ResolvedImportRecord>> => imports.resolve({ action: 'link', recordId, entryId })

/** Guarda el estado de cuenta de un pendiente. No crea compras ni cambia la deuda. */
export async function confirmStatement(
  { recordId }: { recordId: ImportedRecord['id'] },
  { imports, cards }: { imports: Pick<ImportStore, 'record'>; cards: Pick<CardStore, 'recordStatement'> },
  now?: Clock,
): Promise<Result<RecordedStatement>> {
  const detail = await imports.record(recordId)
  if (!detail.ok) return detail
  const { content, accountId, state } = detail.value.record
  if (content.type !== 'statement') return fail('invalid_input', 'record')
  if (accountId === null) return fail('invalid_input', 'account')
  if (state === 'dismissed') return fail('already_resolved')
  return recordStatement({ idempotency: keyOf(detail.value), accountId, ...content.statement }, { cards }, now)
}
