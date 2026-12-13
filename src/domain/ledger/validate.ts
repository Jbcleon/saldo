import {
  type AccountRef,
  ENTRY_SYSTEM_ROLES,
  type JournalDraft,
  JournalDraftSchema,
  type PostEntryRequest,
  PostEntryRequestSchema,
  type Posting,
  type Result,
  type SystemAccountRole,
  type UnitCode,
} from '@/contracts'
import { attempt, Fault } from '../fault'
import { convert, minorOf } from '../money/money'
import { buildOperation, type OperationContext } from './operations'

export type UnitOf = (ref: Exclude<AccountRef, { kind: 'system' }>) => UnitCode | undefined

const FX_ROLES: readonly SystemAccountRole[] = ['fx_gain', 'fx_loss', 'uf_gain', 'uf_loss']

/** Operaciones con dos valorizaciones que pueden diferir aunque no haya un ajuste de costo. */
const TWO_SIDED: readonly JournalDraft['kind'][] = ['own_transfer', 'debt_payment', 'refund']

export const isCostAdjustment = (posting: Posting, bookUnit: UnitCode) =>
  posting.fx === null && posting.amount.unit !== bookUnit && minorOf(posting.amount) === 0n

const isFxDifference = ({ account }: Posting) => account.kind === 'system' && FX_ROLES.includes(account.role)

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
 * `fx_loss`. Sin ese movimiento sería una diferencia no realizada, que no se contabiliza.
 */
function checkFxDifferences({ kind, bookUnit, postings, intent }: JournalDraft) {
  const differences = postings.filter(isFxDifference)
  for (const { account, bookAmount } of differences) {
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

/**
 * Valida una operación nueva reconstruyéndola a partir de su intención y lecturas confiables. Solo acepta la forma
 * canónica del constructor. No se autoriza escritura con una función que solo resuelve unidades de cuenta.
 * La persistencia debe repetir el cálculo independientemente, después de bloquear cuentas y comprobar basis.
 */
export const validateDraft = (draft: JournalDraft, context: OperationContext): Result<JournalDraft> =>
  attempt(() => {
    const parsed = JournalDraftSchema.safeParse(draft)
    if (!parsed.success) throw new Fault('invalid_input', 'draft')
    if (typeof context !== 'object' || context === null || !(context.accounts instanceof Map)) {
      throw new Fault('invalid_input', 'context_required')
    }
    const input = parsed.data
    if (input.intent === undefined || input.kind === 'opening') throw new Fault('review_required', 'intent_required')
    if (input.intent.type !== input.kind || input.bookUnit !== context.bookUnit)
      throw new Fault('invalid_input', 'intent_kind')
    const expected = buildOperation(
      {
        ...input.intent,
        occurredOn: input.occurredOn,
        postedOn: input.postedOn,
        description: input.description,
        idempotency: { source: 'manual', connectionId: null, reference: 'validation' },
      },
      context,
    )
    if (!expected.ok) throw new Fault(expected.error.code, expected.error.detail)
    if (JSON.stringify(input) !== JSON.stringify(expected.value.draft))
      throw new Fault('invalid_input', 'noncanonical_postings')
    return input
  })

/** También comprueba que la solicitud declare exactamente las versiones y devoluciones leídas para calcular. */
export const validatePostRequest = (request: PostEntryRequest, context: OperationContext): Result<PostEntryRequest> =>
  attempt(() => {
    const parsed = PostEntryRequestSchema.safeParse(request)
    if (!parsed.success) throw new Fault('invalid_input', 'request')
    const validated = validateDraft(parsed.data.draft, context)
    if (!validated.ok) throw new Fault(validated.error.code, validated.error.detail)
    const expected = buildOperation(
      {
        ...parsed.data.draft.intent,
        occurredOn: parsed.data.draft.occurredOn,
        postedOn: parsed.data.draft.postedOn,
        description: parsed.data.draft.description,
        idempotency: parsed.data.idempotency,
      },
      context,
    )
    if (!expected.ok) throw new Fault(expected.error.code, expected.error.detail)
    const actual = parsed.data.basis
    const required = expected.value.basis
    if (
      actual.positions.length !== required.positions.length ||
      required.positions.some((p) => !actual.positions.some((a) => a.accountId === p.accountId))
    ) {
      throw new Fault('invalid_input', 'basis_accounts')
    }
    if (
      required.positions.some(
        (p) => actual.positions.find((a) => a.accountId === p.accountId)?.version !== p.version,
      ) ||
      JSON.stringify(actual.refunded) !== JSON.stringify(required.refunded)
    )
      throw new Fault('stale_position')
    return parsed.data
  })
