import type { AccountRef, JournalDraft, Posting, Result, SystemAccountRole, UnitCode } from '@/contracts'
import { attempt, Fault } from '../fault'
import { convert, minorOf } from '../money/money'

export type UnitOf = (ref: Exclude<AccountRef, { kind: 'system' }>) => UnitCode | undefined

const FX_ROLES: readonly SystemAccountRole[] = ['fx_gain', 'fx_loss']

/** Cuentas nominales que admite cada operación. Un pago o una transferencia nunca registra ingreso ni gasto ordinario. */
const ROLES: Record<JournalDraft['kind'], readonly SystemAccountRole[]> = {
  opening: ['opening_balance'],
  expense: ['expense', 'fees', 'interest', ...FX_ROLES],
  income: ['income', 'fees', ...FX_ROLES],
  own_transfer: ['fees', ...FX_ROLES],
  debt_payment: ['fees', 'interest', ...FX_ROLES],
  refund: ['expense', ...FX_ROLES],
}

/** Operaciones con dos valorizaciones que pueden diferir aunque no haya un ajuste de costo. */
const TWO_SIDED: readonly JournalDraft['kind'][] = ['own_transfer', 'debt_payment', 'refund']

export const isCostAdjustment = (posting: Posting, bookUnit: UnitCode) =>
  posting.fx === null && posting.amount.unit !== bookUnit && minorOf(posting.amount) === 0n

const isFxDifference = ({ account }: Posting) => account.kind === 'system' && FX_ROLES.includes(account.role)

function checkPosting(posting: Posting, draft: JournalDraft, unitOf: UnitOf) {
  const { account, amount, bookAmount, fx } = posting
  if (account.kind === 'system' && !ROLES[draft.kind].includes(account.role)) {
    throw new Fault('invalid_input', `${draft.kind}/${account.role}`)
  }
  if (account.kind === 'opening' && draft.kind !== 'opening') {
    throw new Fault('invalid_input', `${draft.kind}/${account.kind}`)
  }
  const unit = account.kind === 'system' ? draft.bookUnit : unitOf(account)
  if (unit === undefined) throw new Fault('not_found')
  if (amount.unit !== unit || bookAmount.unit !== draft.bookUnit) throw new Fault('unit_mismatch', amount.unit)

  if (amount.unit === draft.bookUnit) {
    if (fx !== null || amount.minor !== bookAmount.minor) throw new Fault('fx_mismatch', 'same_unit')
  } else if (fx !== null) {
    if (fx.quote !== draft.bookUnit || convert(amount, fx).minor !== bookAmount.minor) {
      throw new Fault('fx_mismatch', `${amount.unit}/${draft.bookUnit}`)
    }
  } else if (!isCostAdjustment(posting, draft.bookUnit)) {
    throw new Fault('fx_quote_missing', `${amount.unit}/${draft.bookUnit}`)
  }
}

/**
 * Cada ajuste de costo acompaña a un movimiento de la misma cuenta y tiene su contrapartida exacta en `fx_gain` o
 * `fx_loss`. Sin ese movimiento sería una diferencia no realizada, que no se contabiliza.
 */
function checkFxDifferences({ kind, bookUnit, postings }: JournalDraft) {
  const differences = postings.filter(isFxDifference)
  for (const { account, bookAmount } of differences) {
    const isGain = account.kind === 'system' && account.role === 'fx_gain'
    if (isGain ? minorOf(bookAmount) >= 0n : minorOf(bookAmount) <= 0n) throw new Fault('fx_mismatch', 'fx_sign')
  }
  for (const adjustment of postings.filter((posting) => isCostAdjustment(posting, bookUnit))) {
    const id = adjustment.account.kind === 'account' ? adjustment.account.id : undefined
    const moved = postings.some((p) => p.fx !== null && p.account.kind === 'account' && p.account.id === id)
    const counterpart = differences.findIndex((d) => minorOf(d.bookAmount) === -minorOf(adjustment.bookAmount))
    if (!moved || counterpart === -1) throw new Fault('fx_mismatch', 'cost_adjustment')
    differences.splice(counterpart, 1)
  }
  const allowed = TWO_SIDED.includes(kind) && postings.some((posting) => posting.fx !== null)
  if (differences.length > 0 && !allowed) throw new Fault('fx_mismatch', 'fx_difference')
}

/** Lanza `Fault`. El orden fija qué código se informa: cuentas y unidades, tasas, suma y diferencias de cambio. */
export function assertDraft(draft: JournalDraft, unitOf: UnitOf): JournalDraft {
  if (draft.postings.length < 2) throw new Fault('invalid_input', 'postings')
  for (const posting of draft.postings) checkPosting(posting, draft, unitOf)
  const total = draft.postings.reduce((sum, posting) => sum + minorOf(posting.bookAmount), 0n)
  if (total !== 0n) throw new Fault('unbalanced')
  checkFxDifferences(draft)
  return draft
}

/** Invariantes del asiento. PostgreSQL las vuelve a comprobar con los mismos casos. */
export const validateDraft = (draft: JournalDraft, unitOf: UnitOf): Result<JournalDraft> =>
  attempt(() => assertDraft(draft, unitOf))
