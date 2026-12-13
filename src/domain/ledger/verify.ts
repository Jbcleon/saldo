import {
  type JournalDraft,
  JournalDraftSchema,
  type PostEntryRequest,
  PostEntryRequestSchema,
  RefundedSchema,
  type Result,
} from '@/contracts'
import { attempt, Fault } from '../fault'
import { type BuiltOperation, buildOperation, type OperationContext } from './operations'

const sameContent = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Reconstruye la operación desde su intención y las lecturas confiables, y exige la misma forma canónica. Ambos lados
 * pasan por el esquema, que fija el orden de las claves: no importa cómo las haya ordenado `jsonb`.
 */
function rebuild(draft: JournalDraft, context: OperationContext): BuiltOperation {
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
  if (!sameContent(input, expected.value.draft)) throw new Fault('invalid_input', 'noncanonical_postings')
  return expected.value
}

/**
 * Valida una operación nueva. Solo acepta la forma canónica del constructor: no se autoriza una escritura con una función
 * que solo resuelve unidades de cuenta. La persistencia debe repetir el cálculo independientemente, después de bloquear
 * cuentas y comprobar `basis`.
 */
export const validateDraft = (draft: JournalDraft, context: OperationContext): Result<JournalDraft> =>
  attempt(() => rebuild(draft, context).draft)

/** También comprueba que la solicitud declare exactamente las versiones y devoluciones leídas para calcular. */
export const validatePostRequest = (request: PostEntryRequest, context: OperationContext): Result<PostEntryRequest> =>
  attempt(() => {
    const parsed = PostEntryRequestSchema.safeParse(request)
    if (!parsed.success) throw new Fault('invalid_input', 'request')
    const { positions, refunded } = rebuild(parsed.data.draft, context).basis
    const declared = new Map(parsed.data.basis.positions.map((p) => [p.accountId, p.version]))
    if (declared.size !== positions.length || positions.some((p) => !declared.has(p.accountId))) {
      throw new Fault('invalid_input', 'basis_accounts')
    }
    const current = refunded === null ? null : RefundedSchema.parse(refunded)
    if (
      positions.some((p) => declared.get(p.accountId) !== p.version) ||
      !sameContent(parsed.data.basis.refunded, current)
    )
      throw new Fault('stale_position')
    return parsed.data
  })
