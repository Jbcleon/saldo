import { describe, expect, it, vi } from 'vitest'
import type { SaldoSession } from '@/application/ports'
import { fail, money, ok } from '@/contracts'
import { parseAmount, parseRate } from '../../../src/app/_forms/parse'
import { createCategory, createOperation, openAccount, reverseEntry, submit } from '../../../src/app/_forms/submit'

const ACCOUNT = '00000000-0000-4000-8001-000000000001'
const ENTRY = '00000000-0000-4000-8003-000000000001'

const form = (fields: Record<string, string>) => {
  const data = new FormData()
  for (const [name, value] of Object.entries(fields)) data.set(name, value)
  return data
}

function session(over: { [K in keyof SaldoSession]?: Partial<SaldoSession[K]> } = {}) {
  const off = async () => fail('unavailable')
  return {
    reader: {
      accounts: async () => ok([{ id: ACCOUNT, unit: 'CLP' }]),
      quoteBasis: async () => ok({ bookUnit: 'CLP', officialQuotes: [] }),
      operationBasis: off,
      recorded: off,
      entry: off,
      ...over.reader,
    },
    ledger: { post: off, openAccount: off, reverse: off, ...over.ledger },
    reviews: { enqueue: off, ...over.reviews },
    categories: { create: off, ...over.categories },
  } as unknown as SaldoSession
}

describe('importes escritos en es-CL', () => {
  it('convierte a unidades menores sin pasar por number', () => {
    expect(parseAmount('1.234.567', 'CLP')).toEqual(money('CLP', 1_234_567n))
    expect(parseAmount('-12,5', 'USD')).toEqual(money('USD', -1250n))
    expect(parseAmount('9007199254740993', 'CLP')?.minor).toBe('9007199254740993')
    expect(parseAmount('37.000,1234', 'CLF')?.minor).toBe('370001234')
  })

  it.each(['', '12,5', '1.23', '1,234.5', '$100', '1 000', '1e3'])('rechaza %j en pesos', (text) => {
    expect(parseAmount(text, 'CLP')).toBeNull()
  })

  it('acepta una tasa positiva y rechaza cero o negativa', () => {
    expect(parseRate('1.050,75')).toBe('1050.75')
    expect(parseRate('0')).toBeNull()
    expect(parseRate('-3')).toBeNull()
  })
})

describe('formularios', () => {
  const account = { reference: 'r1', name: 'Vista', productKind: 'demand', unit: 'CLP', openedOn: '2026-01-02' }

  it('la demostración no escribe', async () => {
    const state = await submit(null, form({}), createCategory)
    expect(state).toEqual({ status: 'error', message: 'La demostración es de solo lectura.' })
  })

  it('un saldo desconocido abre la cuenta sin asiento ni cero', async () => {
    const open = vi.fn(async () => ok({ outcome: 'created' as const, accountId: ACCOUNT, openingEntryId: null }))
    const app = session({ ledger: { openAccount: open } as never })
    const state = await submit(app, form({ ...account, balanceState: 'unknown', openingBalance: '' }), openAccount)
    expect(state).toMatchObject({ status: 'done', href: `/cuentas/${ACCOUNT}` })
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ openingKnown: false, opening: null }))
  })

  it('no envía propietario aunque el formulario lo traiga', async () => {
    const open = vi.fn(async () => ok({ outcome: 'created' as const, accountId: ACCOUNT, openingEntryId: null }))
    const app = session({ ledger: { openAccount: open } as never })
    await submit(app, form({ ...account, balanceState: 'unknown', ownerId: 'otro' }), openAccount)
    expect(JSON.stringify(open.mock.calls)).not.toContain('otro')
  })

  it('un dato inválido no llega a la sesión', async () => {
    const open = vi.fn()
    const app = session({ ledger: { openAccount: open } as never })
    const state = await submit(app, form({ ...account, openingBalance: '10,5' }), openAccount)
    expect(state.status).toBe('error')
    expect(open).not.toHaveBeenCalled()
  })

  it('sin respuesta el resultado es desconocido, nunca un éxito', async () => {
    const state = await submit(session(), form({ name: 'Hogar' }), createCategory)
    expect(state.status).toBe('unknown')
    const thrown = session({ categories: { create: () => Promise.reject(new Error('red')) } })
    expect((await submit(thrown, form({ name: 'Hogar' }), createCategory)).status).toBe('unknown')
  })

  it('sin poder leer las cuentas no se envía nada', async () => {
    const post = vi.fn()
    const app = session({ reader: { accounts: async () => fail('unavailable') }, ledger: { post } })
    const state = await submit(app, form({ type: 'expense' }), createOperation)
    expect(state).toMatchObject({ status: 'error' })
    expect(post).not.toHaveBeenCalled()
  })

  it('revertir exige confirmación explícita', async () => {
    const reverse = vi.fn()
    const state = await submit(
      session({ ledger: { reverse } }),
      form({ reference: 'r2', entryId: ENTRY, reversedOn: '2026-01-02', reason: 'error' }),
      reverseEntry,
    )
    expect(state.status).toBe('error')
    expect(reverse).not.toHaveBeenCalled()
  })
})
