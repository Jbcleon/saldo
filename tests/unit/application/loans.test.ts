import { describe, expect, it, vi } from 'vitest'
import { type PayLoanInstallment, payLoanInstallment } from '@/application/loans'
import {
  type EntryId,
  fail,
  type LoanSchedule,
  money,
  type OperationBasis,
  ok,
  type PlanningBasis,
  type PostEntryRequest,
  type Result,
  type ReviewOperationRequest,
  type SavedLoanSchedule,
  type SettleLoanInstallmentRequest,
} from '@/contracts'
import { ACCOUNTS, type AccountKey, entryId, idOf } from '../domain/support'

const clp = (minor: bigint) => money('CLP', minor)
const now = () => new Date('2026-01-20T15:00:00Z')
const breakdown = { principal: clp(80_000n), interest: clp(15_000n), fees: clp(0n), insurance: clp(5_000n) }
const schedule = (settled: LoanSchedule['settled'] = []): LoanSchedule => ({
  ...{ accountId: idOf('loan'), asOf: '2026-01-01', source: 'issuer', settled },
  installments: [
    { number: 1, dueOn: '2026-01-15', total: clp(100_000n), breakdown },
    { number: 2, dueOn: '2026-02-15', total: clp(100_000n), breakdown: null },
  ],
})
const command: PayLoanInstallment = {
  idempotency: { source: 'manual', connectionId: null, reference: 'pago-1' },
  ...{ accountId: idOf('loan'), number: 1, fromAccountId: idOf('bank'), paid: clp(100_000n), fee: null },
  ...{ breakdown: null, occurredOn: '2026-01-15', postedOn: '2026-01-15', description: 'Cuota 1' },
}
const position = (key: AccountKey, minor: bigint): OperationBasis['accounts'][number] => ({
  ...{ accountId: idOf(key), productKind: ACCOUNTS[key].productKind, unit: ACCOUNTS[key].unit, status: 'open' },
  ...{ version: 1, openingKnown: true, quantity: clp(minor), cost: clp(minor) },
})

const setup = (loan: LoanSchedule, recorded: EntryId | null = null, saved?: Result<SavedLoanSchedule>) => {
  const post = vi.fn(async (_: PostEntryRequest) => ok({ outcome: 'created' as const, entryId: entryId(1) }))
  const settle = vi.fn(
    async ({ accountId }: SettleLoanInstallmentRequest) => saved ?? ok({ outcome: 'created' as const, accountId }),
  )
  const enqueue = vi.fn(async (_: ReviewOperationRequest) => fail('unavailable'))
  const accounts = [position('bank', 500_000n), position('loan', -900_000n)]
  const ports = {
    reader: {
      operationBasis: async () => ok({ bookUnit: 'CLP' as const, accounts, refundOf: null, officialQuotes: [] }),
      recorded: async () => ok(recorded === null ? null : { outcome: 'replayed' as const, entryId: recorded }),
    },
    ledger: { post },
    review: { enqueue },
    planning: { basis: async () => ok({ loans: [loan] } as unknown as PlanningBasis), settleLoanInstallment: settle },
  }
  return {
    post,
    settle,
    pay: (extra: Partial<PayLoanInstallment> = {}) => payLoanInstallment({ ...command, ...extra }, ports, now),
  }
}

describe('pagar una cuota', () => {
  it('registra un solo asiento con el desglose del calendario y lo vincula', async () => {
    const { post, settle, pay } = setup(schedule())
    expect(await pay()).toMatchObject({ value: { state: 'posted', settlement: { ok: true } } })
    expect(post).toHaveBeenCalledOnce()
    const roles = post.mock.calls[0]?.[0].draft.postings.map(({ account, bookAmount }) => [
      account.kind === 'system' ? account.role : account.kind,
      bookAmount.minor,
    ])
    expect(roles).toEqual([
      ['account', '-100000'],
      ['account', '80000'],
      ['interest', '15000'],
      ['insurance', '5000'],
    ])
    expect(settle).toHaveBeenCalledWith({
      idempotency: { ...command.idempotency, reference: 'pago-1:credito' },
      ...{ accountId: idOf('loan'), number: 1, entryIds: [entryId(1)] },
    })
  })

  it('un atraso usa lo que realmente se cobró', async () => {
    const { post, pay } = setup(schedule())
    const late = { ...breakdown, interest: clp(18_000n) }
    expect((await pay({ breakdown: late, paid: clp(103_000n) })).ok).toBe(true)
    expect(post.mock.calls[0]?.[0].draft.intent).toMatchObject({ charges: { interest: clp(18_000n), fees: null } })
    expect(await pay({ paid: clp(103_000n) })).toEqual(fail('unbalanced', 'transfer_amounts'))
  })

  it('una cuota pagada no se paga otra vez, y repetir el mismo pago no escribe nada', async () => {
    const settled = [{ number: 1, entryIds: [entryId(1)] }]
    const replay = setup(schedule(settled), entryId(1))
    expect(await replay.pay()).toMatchObject({ value: { state: 'posted', posted: { entryId: entryId(1) } } })
    for (const recorded of [null, entryId(2)]) {
      const other = setup(schedule(settled), recorded)
      expect(await other.pay()).toEqual(fail('already_resolved', 'installment'))
      expect(other.post).not.toHaveBeenCalled()
      expect(other.settle).not.toHaveBeenCalled()
    }
    expect(replay.post).not.toHaveBeenCalled()
  })

  it('si falla el vínculo, el pago queda registrado y repetirlo solo vincula', async () => {
    expect(await setup(schedule(), null, fail('unavailable')).pay()).toMatchObject({
      value: { state: 'posted', settlement: { ok: false, error: { code: 'unavailable' } } },
    })
    const again = setup(schedule(), entryId(1))
    expect(await again.pay()).toMatchObject({ value: { state: 'posted', settlement: { ok: true } } })
    expect(again.post).not.toHaveBeenCalled()
    expect(again.settle).toHaveBeenCalledOnce()
  })

  it('rechaza un desglose inválido sin escribir nada', async () => {
    const { post, pay } = setup(schedule())
    const invalid = [clp(-1n), { ...clp(0n), minor: 'mil' }, { ...clp(0n), minor: '1.5' }, null]
    for (const amount of invalid) {
      for (const part of ['principal', 'interest', 'fees', 'insurance']) {
        const declared = { ...breakdown, [part]: amount } as PayLoanInstallment['breakdown']
        expect(await pay({ breakdown: declared })).toEqual(fail('invalid_input', 'breakdown'))
      }
    }
    expect(post).not.toHaveBeenCalled()
  })

  it('si otro pago simultáneo ya cumplió la cuota, lo informa en vez de ocultar el segundo asiento', async () => {
    const { pay } = setup(schedule(), null, fail('already_resolved', 'installment'))
    expect(await pay()).toMatchObject({
      value: { state: 'posted', settlement: { ok: false, error: { code: 'already_resolved' } } },
    })
  })

  it('no supone el desglose ni registra una cuota sin capital', async () => {
    const { post, pay } = setup(schedule())
    expect(await pay({ number: 2 })).toEqual(fail('invalid_input', 'breakdown_required'))
    expect(await pay({ number: 3 })).toEqual(fail('not_found', 'installment'))
    const onlyInterest = { ...breakdown, principal: clp(0n) }
    expect(await pay({ breakdown: onlyInterest })).toEqual(fail('invalid_input', 'principal_required'))
    expect(post).not.toHaveBeenCalled()
  })
})
