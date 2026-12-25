import { describe, expect, it, vi } from 'vitest'
import { demoReader } from '@/app/_data/demo-reader'
import { getCommitments } from '@/app/_data/reader'
import HomePage from '@/app/page'
import { readPlanning } from '@/application/planning'
import { fail } from '@/contracts'

vi.mock('@/application/planning', () => ({ readPlanning: vi.fn(async () => fail('unavailable')) }))
vi.mock('@/app/_data/planning', () => ({ planningOf: () => ({}) }))
vi.mock('@/app/_data/reader', async () => {
  const { demoReader } = await import('@/app/_data/demo-reader')
  return {
    first: (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value),
    getReader: () => demoReader(),
    getSession: () => ({}),
    getCommitments: vi.fn(async () => null),
    getMode: () => 'private',
  }
})

describe('horizonte coordinado de Inicio', () => {
  it.each([
    [{}, 1],
    [{ meses: '3' }, 3],
    [{ meses: '24' }, 24],
    [{ meses: 'inválido' }, 1],
  ] as const)('usa el mismo horizonte para planificación y compromisos: %j', async (params, expected) => {
    vi.mocked(readPlanning).mockClear()
    vi.mocked(getCommitments).mockClear()
    await HomePage({ searchParams: Promise.resolve({ ...params, vista: 'detalle' }) })
    expect(readPlanning).toHaveBeenCalledWith(expected, expect.any(Object))
    expect(getCommitments).toHaveBeenCalledWith(expected)
    const overview = await demoReader().overview()
    expect(overview.ok).toBe(true)
  })
})
