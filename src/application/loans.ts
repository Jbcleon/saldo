import {
  type AccountId,
  fail,
  type IdempotencyKey,
  type LoanBreakdown,
  LoanBreakdownSchema,
  type LoanInstallment,
  type Money,
  ok,
  type RecordOperation,
  RecordOperationSchema,
  type Result,
  type SavedLoanSchedule,
} from '@/contracts'
import type { Clock } from './dates'
import { settleLoanInstallment } from './planning'
import type { PlanningStore } from './ports'
import { derivedKey, type OperationOutcome, prepare, type RecordPorts, recordOperation } from './record-operation'

export type PayLoanInstallment = {
  idempotency: IdempotencyKey
  /** El crédito. */
  accountId: AccountId
  number: LoanInstallment['number']
  fromAccountId: AccountId
  /** Todo lo que salió para pagar la cuota, sin la comisión de quien transfiere. */
  paid: Money
  fee: Money | null
  /** Lo que realmente se cobró, si difiere del calendario, como en un pago atrasado. `null` usa el del calendario. */
  breakdown: LoanBreakdown | null
  occurredOn: string
  postedOn: string
  description: string
}

/** `settlement` informa por separado: el pago queda registrado aunque vincularlo con la cuota haya fallado. */
export type LoanPaymentOutcome = OperationOutcome & { settlement: Result<SavedLoanSchedule> | null }

const positive = (amount: Money) => (BigInt(amount.minor) > 0n ? amount : null)

/** El capital reduce la deuda y lo demás es gasto. Sin desglose no se supone que todo fue capital. */
function operationOf(command: PayLoanInstallment, breakdown: LoanBreakdown): Result<RecordOperation> {
  const { idempotency, accountId, fromAccountId, paid, fee, occurredOn, postedOn, description } = command
  if (positive(breakdown.principal) === null) return fail('invalid_input', 'principal_required')
  const charges = {
    interest: positive(breakdown.interest),
    fees: positive(breakdown.fees),
    insurance: positive(breakdown.insurance),
  }
  const hasCharges = Object.values(charges).some((amount) => amount !== null)
  const parsed = RecordOperationSchema.safeParse({
    ...{ idempotency, occurredOn, postedOn, description, fxQuotes: [] },
    ...{ type: 'debt_payment', fromAccountId, toAccountId: accountId },
    ...{ amountOut: paid, amountIn: breakdown.principal, fee },
    ...(hasCharges ? { charges } : {}),
  })
  return parsed.success ? ok(parsed.data) : fail('invalid_input')
}

/**
 * Paga una cuota del calendario: registra un solo asiento y después la vincula, para que deje de contar como comprometida.
 * Es seguro repetirlo completo. Una cuota que ya está pagada con otro asiento falla con `already_resolved` antes de
 * escribir. Si el pago queda en revisión, la cuota sigue pendiente.
 *
 * Dos pagos simultáneos con claves distintas pueden registrar dos asientos, porque ambos leen la cuota pendiente. Solo uno se
 * vincula: el otro recibe `already_resolved` en `settlement`, y la persona debe revisar si lo registró dos veces.
 */
export async function payLoanInstallment(
  command: PayLoanInstallment,
  { planning, ...ports }: RecordPorts & { planning: Pick<PlanningStore, 'basis' | 'settleLoanInstallment'> },
  now?: Clock,
): Promise<Result<LoanPaymentOutcome>> {
  const { accountId, number } = command
  const basis = await planning.basis()
  if (!basis.ok) return basis
  const loan = basis.value.loans.find((schedule) => schedule.accountId === accountId)
  const installment = loan?.installments.find((item) => item.number === number)
  if (loan === undefined || installment === undefined) return fail('not_found', 'installment')
  const breakdown = command.breakdown ?? installment.breakdown
  if (breakdown === null) return fail('invalid_input', 'breakdown_required')
  // Un cargo negativo se perdería al separar los que son cero: se rechaza en vez de descartarlo.
  const declared = LoanBreakdownSchema.safeParse(breakdown)
  if (!declared.success) return fail('invalid_input', 'breakdown')
  const operation = operationOf(command, declared.data)
  if (!operation.ok) return operation

  const paid = loan.settled.find((item) => item.number === number)
  if (paid !== undefined) {
    // Repetir el mismo pago es válido; pagar dos veces la misma cuota, no.
    const same = await prepare(operation.value, ports.reader)
    if (!same.ok && same.error.code === 'unavailable') return same
    if (!same.ok || !('posted' in same.value) || !paid.entryIds.includes(same.value.posted.entryId)) {
      return fail('already_resolved', 'installment')
    }
    return ok({ state: 'posted', posted: same.value.posted, settlement: ok({ outcome: 'replayed', accountId }) })
  }

  const recorded = await recordOperation(operation.value, ports, now)
  if (!recorded.ok) return recorded
  if (recorded.value.state === 'needs_review') return ok({ ...recorded.value, settlement: null })
  const settlement = await settleLoanInstallment(
    {
      idempotency: derivedKey(command.idempotency, 'credito'),
      ...{ accountId, number, entryIds: [recorded.value.posted.entryId] },
    },
    { planning },
  )
  return ok({ ...recorded.value, settlement })
}
