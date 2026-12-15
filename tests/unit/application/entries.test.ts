import { describe, expect, it, vi } from 'vitest'
import { classifyEntry } from '@/application/classify-entry'
import { entryOptions, reverseEntry } from '@/application/entries'
import {
  type Category,
  CategoryIdSchema,
  type EntryDetail,
  fail,
  type JournalEntry,
  money,
  ok,
  type Split,
} from '@/contracts'
import { VALID_DRAFTS } from '../../cases/journal'
import { confirm, refundOf } from '../domain/support'

const now = () => new Date('2026-01-20T15:00:00Z')
const entryOf = (name: string): JournalEntry => {
  const draft = VALID_DRAFTS[name]
  if (draft === undefined) throw new Error(`falta el asiento: ${name}`)
  return confirm(draft)
}
const purchase = entryOf('compra con débito')
const idempotency = { source: 'manual' as const, connectionId: null, reference: 'r-1' }
const detailOf = (entry: JournalEntry, refunded = 0n, splits: Split[] = []): EntryDetail => ({
  entry,
  splits,
  refunded: entry.kind === 'expense' ? (refundOf(entry, refunded, refunded)?.refunded ?? null) : null,
  evidence: [],
})

describe('revertir', () => {
  const request = { idempotency, entryId: purchase.id, reversedOn: '2026-01-20', reason: 'Duplicado' }
  const ports = () => ({
    reader: { entry: vi.fn(async () => ok(purchase)) },
    ledger: { reverse: vi.fn(async () => ok({ outcome: 'created' as const, entryId: purchase.id })) },
  })

  it('envía la solicitud tal cual: las partidas las calcula la base', async () => {
    const p = ports()
    expect(await reverseEntry(request, p, now)).toMatchObject({ ok: true })
    expect(p.ledger.reverse).toHaveBeenCalledWith(request)
  })

  it('no admite una fecha futura ni anterior al hecho', async () => {
    const p = ports()
    for (const reversedOn of ['2026-01-21', '2026-01-14']) {
      expect(await reverseEntry({ ...request, reversedOn }, p, now)).toMatchObject({ error: { code: 'invalid_input' } })
    }
    expect(p.ledger.reverse).not.toHaveBeenCalled()
  })
})

describe('opciones de un asiento', () => {
  const total = money('CLP', 15_990n)

  it('un gasto se clasifica, se devuelve y se revierte', () => {
    expect(entryOptions(detailOf(purchase))).toEqual({ classifiable: total, refundable: total, reversible: true })
  })

  it('con una devolución parcial queda el resto, y primero hay que revertir la devolución', () => {
    expect(entryOptions(detailOf(purchase, 5_990n))).toEqual({
      classifiable: total,
      refundable: money('CLP', 10_000n),
      reversible: false,
    })
    expect(entryOptions(detailOf(purchase, 15_990n)).refundable).toBeNull()
  })

  it('lo revertido no admite más cambios contables', () => {
    const reversed = { ...purchase, reversedBy: purchase.id }
    expect(entryOptions(detailOf(reversed))).toMatchObject({ refundable: null, reversible: false })
  })

  it('un pago de tarjeta no se clasifica ni se devuelve', () => {
    expect(entryOptions(detailOf(entryOf('pago de tarjeta, sin repetir el gasto')))).toEqual({
      classifiable: null,
      refundable: null,
      reversible: true,
    })
  })
})

describe('clasificar', () => {
  const category = (n: number, archived = false): Category => ({
    id: CategoryIdSchema.parse(`00000000-0000-4000-a000-00000000000${n}`),
    parentId: null,
    name: `Categoría ${n}`,
    archived,
  })
  const [food, home, old] = [category(1), category(2), category(3, true)]
  const split = ({ id }: Category, minor: bigint): Split => ({ categoryId: id, amount: money('CLP', minor) })
  const run = async (splits: Split[], current: Split[] = []) => {
    const classify = vi.fn(async () => ok({ outcome: 'created' as const, entryId: purchase.id }))
    const result = await classifyEntry(
      { idempotency, entryId: purchase.id, splits },
      {
        reader: { entryDetail: async () => ok(detailOf(purchase, 0n, current)) },
        ledger: { classify },
        categories: { list: async () => ok([food, home, old]) },
      },
    )
    return { code: result.ok ? 'ok' : result.error.code, sent: classify.mock.calls.length }
  }

  it.each([
    ['divide el importe exacto', [split(food, 10_000n), split(home, 5_990n)], 'ok'],
    ['deja sin categoría', [], 'ok'],
    ['no acepta una división incompleta', [split(food, 10_000n)], 'split_mismatch'],
    ['no acepta una categoría archivada nueva', [split(old, 15_990n)], 'invalid_input'],
    ['no acepta una categoría desconocida', [split(category(9), 15_990n)], 'not_found'],
  ])('%s', async (_, splits, code) => {
    expect(await run(splits)).toEqual({ code, sent: code === 'ok' ? 1 : 0 })
  })

  it('conserva una categoría archivada que el movimiento ya tenía', async () => {
    expect(await run([split(old, 15_990n)], [split(old, 15_990n)])).toEqual({ code: 'ok', sent: 1 })
  })

  it('un fallo al leer las categorías se informa', async () => {
    const ports = {
      reader: { entryDetail: async () => ok(detailOf(purchase)) },
      ledger: { classify: vi.fn() },
      categories: { list: async () => fail('unavailable') },
    }
    expect(await classifyEntry({ idempotency, entryId: purchase.id, splits: [] }, ports)).toEqual(fail('unavailable'))
  })
})
