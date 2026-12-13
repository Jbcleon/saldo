import {
  type AccountDetail,
  type FxQuote,
  type OpenAccountRequest,
  OpenAccountRequestSchema,
  PRODUCT_CLASS,
  type RecordOpening,
  type RecordOpeningRequest,
  RecordOpeningRequestSchema,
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

/**
 * Apertura de una cuenta que se creó sin conocer su saldo: el mismo asiento que habría tenido, a su fecha de apertura. Si la
 * cuenta la admite lo decide la base, con la cuenta bloqueada y después de resolver la idempotencia.
 */
export const buildLaterOpening = (
  { idempotency, accountId, openingBalance, fxQuotes }: RecordOpening,
  { account, openedOn }: Pick<AccountDetail, 'account' | 'openedOn'>,
  bookUnit: UnitCode,
  officialQuotes: readonly FxQuote[] = [],
): Result<RecordOpeningRequest> =>
  attempt(() => {
    if (account.id !== accountId) throw new Fault('not_found')
    if (openingBalance.unit !== account.unit) throw new Fault('unit_mismatch')
    const { name, institution, productKind, unit } = account
    const built = buildOpening(
      { idempotency, name, institution, productKind, unit, openedOn, openingBalance, fxQuotes },
      bookUnit,
      officialQuotes,
    )
    if (!built.ok) throw new Fault(built.error.code, built.error.detail)
    const { opening } = built.value
    return RecordOpeningRequestSchema.parse({
      idempotency,
      accountId,
      opening: opening && {
        ...opening,
        postings: opening.postings.map((posting) =>
          posting.account.kind === 'opening' ? { ...posting, account: { kind: 'account', id: accountId } } : posting,
        ),
      },
    })
  })
