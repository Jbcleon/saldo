import {
  type AccountRef,
  ENTRY_SYSTEM_ROLES,
  type JournalDraft,
  type Posting,
  type Result,
  type SystemAccountRole,
  type UnitCode,
} from '@/contracts'
import { attempt, Fault } from '../fault'
import { convert, minorOf } from '../money/money'

export type UnitOf = (ref: Exclude<AccountRef, { kind: 'system' }>) => UnitCode | undefined

const FX_ROLES: readonly SystemAccountRole[] = ['fx_gain', 'fx_loss', 'uf_gain', 'uf_loss']
const ROUNDING_ROLES: readonly SystemAccountRole[] = ['rounding_gain', 'rounding_loss']

/** Operaciones con dos valorizaciones que pueden diferir aunque no haya un ajuste de costo. */
const TWO_SIDED: readonly JournalDraft['kind'][] = ['own_transfer', 'debt_payment', 'refund']

export const isCostAdjustment = (posting: Posting, bookUnit: UnitCode) =>
  posting.fx === null && posting.amount.unit !== bookUnit && minorOf(posting.amount) === 0n

const hasRole = ({ account }: Posting, roles: readonly SystemAccountRole[]) =>
  account.kind === 'system' && roles.includes(account.role)

function checkPosting(posting: Posting, draft: JournalDraft, unitOf: UnitOf) {
  const { account, amount, bookAmount, fx } = posting
  const roles: readonly SystemAccountRole[] = ENTRY_SYSTEM_ROLES[draft.kind]
  if (account.kind === 'system' && !roles.includes(account.role)) {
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
  } else if (posting.valuation === 'carryover') {
    if (draft.kind !== 'own_transfer' || fx !== null || account.kind !== 'account' || minorOf(amount) === 0n) {
      throw new Fault('invalid_input', 'carryover')
    }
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
 * `fx_loss`, o en las de UF. Sin ese movimiento sería una diferencia no realizada, que no se contabiliza.
 */
function checkFxDifferences({ kind, bookUnit, postings, intent }: JournalDraft) {
  // El redondeo nunca es la contrapartida de un ajuste de costo: ese es un resultado económico.
  const differences = postings.filter((posting) => hasRole(posting, FX_ROLES))
  const rounding = postings.filter((posting) => hasRole(posting, ROUNDING_ROLES))
  for (const { account, bookAmount } of [...differences, ...rounding]) {
    const isGain = account.kind === 'system' && account.role.endsWith('_gain')
    if (isGain ? minorOf(bookAmount) >= 0n : minorOf(bookAmount) <= 0n) throw new Fault('fx_mismatch', 'fx_sign')
  }
  for (const adjustment of postings.filter((posting) => isCostAdjustment(posting, bookUnit))) {
    const id = adjustment.account.kind === 'account' ? adjustment.account.id : undefined
    const moved = postings.some(
      (p) => (p.fx !== null || p.valuation === 'carryover') && p.account.kind === 'account' && p.account.id === id,
    )
    const counterpart = differences.findIndex((d) => minorOf(d.bookAmount) === -minorOf(adjustment.bookAmount))
    if (!moved || counterpart === -1) throw new Fault('fx_mismatch', 'cost_adjustment')
    differences.splice(counterpart, 1)
  }
  const historicalForeign =
    kind === 'refund' &&
    intent?.type === 'refund' &&
    intent.historicalPortion !== null &&
    intent.historicalPortion.amount.unit !== bookUnit
  const allowed = TWO_SIDED.includes(kind) && (postings.some((posting) => posting.fx !== null) || historicalForeign)
  if (rounding.length > 0 && !postings.some(({ fx }) => fx?.base === 'CLF')) throw new Fault('fx_mismatch', 'rounding')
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

/** Solo estructura, unidades y suma: no comprueba el costo ni autoriza escrituras. Útil para leer casos históricos. */
export const validateDraftStructure = (draft: JournalDraft, unitOf: UnitOf): Result<JournalDraft> =>
  attempt(() => assertDraft(draft, unitOf))
