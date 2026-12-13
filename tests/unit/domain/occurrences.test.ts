import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { type Recurrence, RecurrenceSchema, type RecurrenceTerms } from '@/contracts'
import { occurrencesOf } from '@/domain/planning'
import { entryId, idOf } from './support'

const ID = '00000000-0000-4000-8000-000000000090'
const monthly = (startsOn: string, day: number, every = 1): RecurrenceTerms => ({
  kind: 'expense',
  description: 'Arriendo sintético',
  accountId: idOf('bank'),
  categoryId: null,
  unit: 'CLP',
  expected: { kind: 'variable', estimate: null },
  frequency: { period: 'month', every, day },
  toleranceDays: 0,
  startsOn,
})
const weekly = (startsOn: string, every: number): RecurrenceTerms => ({
  ...monthly(startsOn, 1),
  frequency: { period: 'week', every },
})
const recurrence = (versions: RecurrenceTerms[], extra: Partial<Recurrence> = {}) =>
  RecurrenceSchema.parse({ id: ID, versions, endsOn: null, resolved: [], ...extra })
const dates = (of: Recurrence, until: string) => occurrencesOf(of, until).map(({ expectedOn }) => expectedOn)

describe('ocurrencias', () => {
  it('un mes corto usa su último día y no corre los siguientes', () => {
    expect(dates(recurrence([monthly('2026-01-31', 31)]), '2026-05-31')).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
    ])
    // Empezar en febrero no hace olvidar el día pactado.
    expect(dates(recurrence([monthly('2026-02-28', 31)]), '2026-04-30')).toEqual([
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ])
  })

  it('la primera es la primera fecha que corresponde desde el inicio', () => {
    expect(dates(recurrence([monthly('2026-01-10', 5)]), '2026-03-04')).toEqual(['2026-02-05'])
    expect(dates(recurrence([monthly('2026-01-05', 5, 3)]), '2026-07-05')).toEqual([
      '2026-01-05',
      '2026-04-05',
      '2026-07-05',
    ])
    expect(dates(recurrence([weekly('2026-12-25', 2)]), '2027-01-22')).toEqual([
      '2026-12-25',
      '2027-01-08',
      '2027-01-22',
    ])
    expect(dates(recurrence([monthly('2026-06-01', 1)]), '2026-05-31')).toEqual([])
  })

  it('un cambio rige desde su fecha y terminar no borra lo anterior', () => {
    const changed = [monthly('2026-01-05', 5), monthly('2026-03-01', 20)]
    expect(dates(recurrence(changed), '2026-04-30')).toEqual(['2026-01-05', '2026-02-05', '2026-03-20', '2026-04-20'])
    expect(dates(recurrence(changed, { endsOn: '2026-03-20' }), '2026-12-31')).toEqual([
      '2026-01-05',
      '2026-02-05',
      '2026-03-20',
    ])
  })

  it('cada resolución queda en su fecha', () => {
    const resolution = { state: 'settled' as const, entryId: entryId(1) }
    const of = recurrence([monthly('2026-01-05', 5)], { resolved: [{ expectedOn: '2026-02-05', resolution }] })
    expect(occurrencesOf(of, '2026-03-05').map((item) => item.resolution)).toEqual([null, resolution, null])
  })

  it('son crecientes, no se repiten y alargar el horizonte no cambia las anteriores', () => {
    const date = fc.date({ min: new Date('2024-01-01'), max: new Date('2027-12-31'), noInvalidDate: true })
    const day = date.map((value) => value.toISOString().slice(0, 10))
    const terms = fc.oneof(
      fc.tuple(day, fc.integer({ min: 1, max: 31 }), fc.integer({ min: 1, max: 14 })).map((args) => monthly(...args)),
      fc.tuple(day, fc.integer({ min: 1, max: 8 })).map((args) => weekly(...args)),
    )
    const versions = fc
      .uniqueArray(terms, { minLength: 1, maxLength: 4, selector: ({ startsOn }) => startsOn })
      .map((all) => all.sort((a, b) => (a.startsOn < b.startsOn ? -1 : 1)))
    fc.assert(
      fc.property(versions, day, (all, until) => {
        const of = recurrence(all)
        const found = dates(of, until)
        expect(found).toEqual([...new Set(found)].sort())
        expect(dates(of, '2029-12-31').filter((on) => on <= until)).toEqual(found)
      }),
      { numRuns: 200 },
    )
  })
})
