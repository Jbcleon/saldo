import { describe, expect, it, vi } from 'vitest'
import type { SaldoSession } from '@/application/ports'
import { fail, ok } from '@/contracts'
import { recordStatement, setCardTerms, submit } from '../../../src/app/_forms/submit'

const CARD = '00000000-0000-4000-8001-000000000008'

const form = (fields: Record<string, string>) => {
  const data = new FormData()
  for (const [name, value] of Object.entries({ reference: 'r1', accountId: CARD, ...fields })) data.set(name, value)
  return data
}

const session = (cards: Partial<SaldoSession['cards']>) =>
  ({
    reader: { accounts: async () => ok([{ id: CARD, unit: 'CLP' }]) },
    cards: { setTerms: async () => fail('unavailable'), recordStatement: async () => fail('unavailable'), ...cards },
  }) as unknown as SaldoSession

describe('formularios de tarjeta', () => {
  it('un cupo o un día vacío queda desconocido, nunca en cero', async () => {
    const setTerms = vi.fn(async () => ok({ outcome: 'created' as const, accountId: CARD }))
    const state = await submit(
      session({ setTerms } as never),
      form({ effectiveFrom: '2026-01-02', creditLimit: '', closingDay: '20', dueDay: '' }),
      setCardTerms,
    )
    expect(state.status).toBe('done')
    expect(setTerms).toHaveBeenCalledWith(expect.objectContaining({ creditLimit: null, closingDay: 20, dueDay: null }))
  })

  it('un vencimiento anterior al cierre no llega a la sesión', async () => {
    const record = vi.fn()
    const state = await submit(
      session({ recordStatement: record }),
      form({ closingOn: '2026-01-20', dueOn: '2026-01-10', total: '10.000' }),
      recordStatement,
    )
    expect(state.status).toBe('error')
    expect(record).not.toHaveBeenCalled()
  })
})
