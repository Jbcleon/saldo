import {
  type FxQuote,
  type OpenAccountRequest,
  OpenAccountRequestSchema,
  PRODUCT_CLASS,
  type Result,
  type UnitCode,
} from '@/contracts'
import { attempt, Fault } from '../fault'
import { moneyOf, negate } from '../money/money'
import { buildOpening } from './operations'

/** Recomprueba una apertura contra la moneda base y publicaciones confiables de la sesión. */
export const validateOpeningRequest = (
  request: OpenAccountRequest,
  bookUnit: UnitCode,
  officialQuotes: readonly FxQuote[] = [],
): Result<OpenAccountRequest> =>
  attempt(() => {
    const parsed = OpenAccountRequestSchema.safeParse(request)
    if (!parsed.success) throw new Fault('invalid_input', 'opening_request')
    const input = parsed.data
    const movements = input.opening?.postings.filter((p) => p.account.kind === 'opening') ?? []
    if (input.opening !== null && (!input.openingKnown || movements.length !== 1))
      throw new Fault('invalid_input', 'opening_state')
    const movement = movements[0]
    const amount = movement?.amount ?? moneyOf(input.account.unit, 0n)
    const expected = buildOpening(
      {
        idempotency: input.idempotency,
        ...input.account,
        openingBalance: !input.openingKnown
          ? null
          : PRODUCT_CLASS[input.account.productKind] === 'asset'
            ? amount
            : negate(amount),
        fxQuotes: movement?.fx === undefined || movement.fx === null ? [] : [movement.fx],
      },
      bookUnit,
      officialQuotes,
    )
    if (!expected.ok) throw new Fault(expected.error.code, expected.error.detail)
    if (JSON.stringify(input) !== JSON.stringify(OpenAccountRequestSchema.parse(expected.value)))
      throw new Fault('invalid_input', 'opening_postings')
    return input
  })
