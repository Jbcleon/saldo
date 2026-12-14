import { describe, expect, it, vi } from 'vitest'
import { readCards, recordInstallmentPurchase, recordStatement, setCardTerms } from '@/application/cards'
import { fail, money, ok, type RecordOperation, type Result, type SetInstallmentPlanRequest } from '@/contracts'
import { FINANCIAL_CASES } from '../../cases/financial'
import { confirm, entryId, idOf, refundOf, single } from '../domain/support'

const idempotency = { source: 'manual' as const, connectionId: null, reference: 'c-1' }
const now = () => new Date('2026-01-20T15:00:00Z')

describe('compra en cuotas', () => {
  const found = FINANCIAL_CASES.find(({ name }) => name === 'compra con tarjeta')
  if (found === undefined) throw new Error('falta el caso compartido')
  const operation = found.operation as Extract<RecordOperation, { type: 'expense' | 'income' }>
  const command = { operation, splits: [], count: 3, firstClosingOn: '2026-01-20' }
  const setup = (saved: Result<{ outcome: 'created'; entryId: ReturnType<typeof entryId> }>) => {
    const posted: unknown[] = []
    const setInstallmentPlan = vi.fn(async (_: SetInstallmentPlanRequest) => saved)
    return {
      posted,
      setInstallmentPlan,
      ports: {
        reader: {
          operationBasis: async () => ok(found.basis),
          recorded: async () => ok(null),
          entryDetail: async () => {
            const entry = confirm(posted[0] as never)
            return ok({ entry, splits: [], refunded: refundOf(entry)?.refunded ?? null, evidence: [] })
          },
        },
        ledger: {
          post: async ({ draft }: { draft: unknown }) => {
            posted.push(draft)
            return ok({ outcome: 'created' as const, entryId: entryId(1) })
          },
          classify: async () => fail('unavailable'),
        },
        review: { enqueue: async () => fail('unavailable') },
        categories: { list: async () => ok([]) },
        cards: { setInstallmentPlan },
      },
    }
  }

  it('registra un solo gasto por el total y después el plan', async () => {
    const { posted, setInstallmentPlan, ports } = setup(ok({ outcome: 'created', entryId: entryId(1) }))
    expect(await recordInstallmentPurchase(command, ports)).toMatchObject({
      ok: true,
      value: { state: 'posted', installments: { ok: true } },
    })
    expect(posted).toHaveLength(1)
    expect(setInstallmentPlan).toHaveBeenCalledWith({
      idempotency: { ...operation.idempotency, reference: `${operation.idempotency.reference}:cuotas` },
      entryId: entryId(1),
      count: 3,
      interest: 'none',
      firstClosingOn: '2026-01-20',
    })
  })

  it('si el plan falla, la compra queda registrada y el fallo a la vista', async () => {
    const { ports } = setup(fail('unavailable'))
    expect(await recordInstallmentPurchase(command, ports)).toMatchObject({
      value: { state: 'posted', installments: { ok: false, error: { code: 'unavailable' } } },
    })
  })

  it('un plan imposible no deja la compra a medias', async () => {
    const { posted, ports } = setup(ok({ outcome: 'created', entryId: entryId(1) }))
    const income = single('income', 'card', 1n) as typeof operation
    for (const wrong of [{ count: 1 }, { firstClosingOn: '2026-01-15' }, { operation: income }]) {
      expect(await recordInstallmentPurchase({ ...command, ...wrong }, ports)).toEqual(
        fail('invalid_input', 'installments'),
      )
    }
    expect(posted).toHaveLength(0)
  })
})

describe('datos del emisor', () => {
  const statement = {
    idempotency,
    accountId: idOf('card'),
    closingOn: '2026-01-20',
    dueOn: '2026-02-05',
    total: money('CLP', 100n),
    minimum: money('CLP', 10n),
  }

  it('un estado de cuenta incoherente o futuro no se guarda', async () => {
    const save = vi.fn(async () => ok({ outcome: 'created' as const, statementId: entryId(1) }))
    const run = (change: object) =>
      recordStatement({ ...statement, ...change }, { cards: { recordStatement: save } }, now)
    for (const wrong of [
      { dueOn: '2026-01-20' },
      { minimum: money('CLP', 101n) },
      { total: money('CLP', -1n), minimum: null },
      { closingOn: '2026-01-21' },
    ]) {
      expect(await run(wrong)).toMatchObject({ error: { code: 'invalid_input' } })
    }
    expect(save).not.toHaveBeenCalled()
    expect(await run({})).toMatchObject({ ok: true })
  })

  it('las condiciones admiten datos desconocidos, pero no un día inexistente ni un cupo negativo', async () => {
    const save = vi.fn(async () => ok({ outcome: 'created' as const, accountId: idOf('card') }))
    const terms = { idempotency, accountId: idOf('card'), effectiveFrom: '2026-02-01' }
    const run = (creditLimit: ReturnType<typeof money> | null, closingDay: number | null) =>
      setCardTerms({ ...terms, creditLimit, closingDay, dueDay: null }, { cards: { setTerms: save } })
    expect(await run(null, null)).toMatchObject({ ok: true })
    expect(await run(null, 32)).toEqual(fail('invalid_input'))
    expect(await run(money('CLP', -1n), 20)).toEqual(fail('invalid_input'))
  })

  it('un fallo de lectura se informa, sin una lista parcial', async () => {
    expect(await readCards(null, { cards: { basis: async () => fail('unavailable') } })).toEqual(fail('unavailable'))
    expect(await readCards(null, { cards: { basis: async () => ok([]) } })).toEqual(ok([]))
  })
})
