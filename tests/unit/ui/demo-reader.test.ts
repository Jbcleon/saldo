import { describe, expect, it } from 'vitest'
import { demoReader } from '@/app/_data/demo-reader'
import { shares } from '@/components/overview/available'
import { AccountSummarySchema, type MeasuredMoney, MovementPageSchema, OverviewSchema } from '@/contracts'

const query = { accountId: null, status: null, from: null, to: null, search: null, cursor: null, limit: 100 }
const value = <T>(result: { ok: true; value: T } | { ok: false }) => {
  if (!result.ok) throw new Error('se esperaba éxito')
  return result.value
}
const minor = (m: MeasuredMoney) => {
  if (m.state === 'unknown') throw new Error('se esperaba un importe')
  return BigInt(m.value.minor)
}

describe('lector de demostración', () => {
  it('entrega datos válidos según los contratos y deterministas', async () => {
    const reader = demoReader()
    const overview = value(await reader.overview())
    OverviewSchema.parse(overview)
    for (const account of value(await reader.accounts())) AccountSummarySchema.parse(account)
    MovementPageSchema.parse(value(await reader.movements(query)))
    expect(value(await demoReader().overview())).toEqual(overview)
  })

  it('libre + reservado + comprometido = líquido', async () => {
    const overview = value(await demoReader().overview())
    expect(minor(overview.free) + minor(overview.reserved) + minor(overview.committed)).toBe(minor(overview.liquid))
  })

  it('pagina sin repetir ni omitir movimientos', async () => {
    const reader = demoReader()
    const all = value(await reader.movements(query)).items
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page: { items: { id: string }[]; nextCursor: string | null } = value(
        await reader.movements({ ...query, cursor, limit: 7 }),
      )
      seen.push(...page.items.map((m) => m.id))
      cursor = page.nextCursor
    } while (cursor)
    expect(seen).toEqual(all.map((m) => m.id))
  })

  it('busca sin distinguir tildes y filtra por estado', async () => {
    const found = value(await demoReader().movements({ ...query, search: 'cafe' })).items
    expect(found.map((m) => m.description)).toEqual(['Café de la esquina'])
    const review = value(await demoReader().movements({ ...query, status: 'needs_review' })).items
    expect(review).toHaveLength(value(await demoReader().overview()).reviewCount)
  })

  it('lo desconocido no es cero', async () => {
    const empty = value(await demoReader('vacio').overview())
    expect(empty.liquid.state).toBe('unknown')
    expect(shares(empty)).toBeNull()
    const loan = value(await demoReader().accounts()).find((a) => a.productKind === 'loan_granted')
    expect(loan?.balance.state).toBe('unknown')
  })

  it('el escenario de error usa el código estable', async () => {
    expect(await demoReader('error').accounts()).toEqual({ ok: false, error: { code: 'unavailable' } })
  })
})
