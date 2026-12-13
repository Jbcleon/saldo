import { describe, expect, it, vi } from 'vitest'
import { overviewOf, readOverview, readTrend } from '@/application/overview'
import {
  type AccountPosition,
  type FxQuote,
  fail,
  type MeasuredAggregateMoney,
  money,
  type OverviewBasis,
  OverviewBasisSchema,
  OverviewSchema,
  ok,
  SYSTEM_ACCOUNT_ROLES,
  type SystemAccountRole,
} from '@/contracts'
import { ACCOUNTS, type AccountKey, expectOk, idOf } from '../domain/support'

const TODAY = '2026-01-16'
const dollar: FxQuote = {
  base: 'USD',
  quote: 'CLP',
  rate: '950',
  date: TODAY,
  source: 'official',
  provider: 'bcch_fx',
  reference: 'Dólar observado sintético',
}
const uf: FxQuote = { ...dollar, base: 'CLF', rate: '40000', provider: 'sii_uf', reference: 'UF sintética' }

const holding = (key: AccountKey, quantity: bigint, cost = quantity, openingKnown = true): AccountPosition => ({
  accountId: idOf(key),
  productKind: ACCOUNTS[key].productKind,
  unit: ACCOUNTS[key].unit,
  status: 'open',
  version: 1,
  openingKnown,
  quantity: money(ACCOUNTS[key].unit, quantity),
  cost: money('CLP', cost),
})

const basis = (
  accounts: AccountPosition[],
  system: Partial<Record<SystemAccountRole, bigint>> = {},
  extra: Partial<OverviewBasis> = {},
): OverviewBasis =>
  OverviewBasisSchema.parse({
    generatedAt: `${TODAY}T15:00:00Z`,
    today: TODAY,
    bookUnit: 'CLP',
    accounts,
    officialQuotes: [dollar, uf],
    month: {
      from: '2026-01-01',
      to: TODAY,
      system: Object.fromEntries(SYSTEM_ACCOUNT_ROLES.map((role) => [role, money('CLP', system[role] ?? 0n)])),
      unmeasuredFx: [],
      unmeasuredUf: [],
    },
    reviewCount: 2,
    ...extra,
  })

/** Además de calcularse, el resumen tiene que cumplir el contrato que lee la interfaz. */
const view = (input: OverviewBasis) => OverviewSchema.parse(expectOk(overviewOf(input)))
const known = (minor: bigint): MeasuredAggregateMoney => ({ state: 'known', value: money('CLP', minor) })
const estimated = (minor: bigint, ...reasons: string[]) => ({
  state: 'estimated',
  value: money('CLP', minor),
  reasons,
})
const unknown = (reason: string) => ({ state: 'unknown', reasons: [reason] })

const holdings = [
  holding('bank', 1_000_000n),
  holding('dollars', 10_000n, 90_000n),
  holding('card', -50_000n),
  holding('mortgage', -1_000_000n, -3_900_000n),
]

describe('resumen', () => {
  it('valoriza a hoy y separa cambio, UF y resultado ordinario', () => {
    const result = view(
      basis(holdings, {
        income: -800_000n,
        expense: 120_000n,
        fees: 3_000n,
        interest: 2_000n,
        fx_gain: -7_000n,
        fx_loss: 1_000n,
        uf_gain: -100n,
        uf_loss: 600n,
        rounding_gain: -2n,
        rounding_loss: 5n,
      }),
    )
    // 100 USD × 950 = 95.000. 100 UF × 40.000 = 4.000.000.
    expect(result).toMatchObject({
      liquid: known(1_095_000n),
      netWorth: known(-2_955_000n),
      assets: known(1_095_000n),
      liabilities: known(4_050_000n),
      fxUnrealized: known(5_000n),
      ufUnrealized: known(-100_000n),
      month: {
        from: '2026-01-01',
        to: TODAY,
        income: known(800_000n),
        expense: known(125_000n),
        result: known(675_000n),
        fxRealized: known(6_000n),
        ufRealized: known(-500n),
        ufRounding: known(-3n),
      },
      reviewCount: 2,
    })
    expect(result.quotes).toEqual([
      { quote: dollar, role: 'current' },
      { quote: uf, role: 'current' },
    ])
  })

  it('reservas, compromisos y dinero libre son desconocidos mientras no se registren', () => {
    for (const accounts of [[], holdings]) {
      const { reserved, committed, free } = view(basis(accounts))
      expect([reserved, committed, free]).toEqual(Array(3).fill(unknown('not_tracked')))
    }
  })

  it('sin cuentas, nada se informa como cero', () => {
    const { liquid, netWorth, assets, liabilities, fxUnrealized, ufUnrealized, month } = view(basis([]))
    const { result, income, expense, fxRealized, ufRealized, ufRounding } = month
    for (const value of [
      ...[liquid, netWorth, assets, liabilities, fxUnrealized, ufUnrealized],
      ...[result, income, expense, fxRealized, ufRealized, ufRounding],
    ]) {
      expect(value).toEqual(unknown('not_tracked'))
    }
  })

  it('solo con deudas, la liquidez es desconocida y el patrimonio no', () => {
    const { liquid, netWorth } = view(basis([holding('card', -50_000n)]))
    expect(liquid).toEqual(unknown('not_tracked'))
    expect(netWorth).toEqual(known(-50_000n))
  })

  it('una deuda desconocida no ensucia los activos, y un sobregiro resta de ellos', () => {
    const accounts = [holding('bank', -30_000n), holding('card', -1n, -1n, false)]
    const { assets, liabilities, netWorth } = view(basis(accounts))
    expect(assets).toEqual(known(-30_000n))
    expect(liabilities).toEqual(unknown('opening_unknown'))
    expect(netWorth).toEqual(estimated(-30_000n, 'opening_unknown'))
  })

  it('una apertura desconocida vuelve estimado el total y no inventa una diferencia de cambio', () => {
    const result = view(basis([holding('bank', 1_000n), holding('savings', 400n, 400n, false)]))
    expect(result.netWorth).toEqual(estimated(1_000n, 'opening_unknown'))
    expect(result.fxUnrealized).toEqual(known(0n))
    expect(view(basis([holding('savings', 400n, 400n, false)])).netWorth).toEqual(unknown('opening_unknown'))
  })

  it('sin publicación del día, el saldo en otra unidad es desconocido y nunca vale su costo', () => {
    const result = view(basis(holdings, {}, { officialQuotes: [uf] }))
    expect(result.liquid).toEqual(estimated(1_000_000n, 'fx_missing'))
    expect(result.fxUnrealized).toEqual(unknown('fx_missing'))
    expect(result.ufUnrealized).toEqual(known(-100_000n))
  })

  it('cada cuenta en otra unidad muestra su costo, su valor y su diferencia, que suman el total', () => {
    const accounts = [...holdings, holding('euros', 5_000n, 50_000n), holding('dollarCard', -1_000n, -8_000n)]
    const { valuations, fxUnrealized, ufUnrealized } = view(basis(accounts))
    const of = (key: AccountKey) => valuations.find(({ accountId }) => accountId === idOf(key))
    expect(valuations).toHaveLength(4)
    expect(of('dollars')).toEqual({
      accountId: idOf('dollars'),
      unit: 'USD',
      balance: { state: 'known', value: money('USD', 10_000n) },
      cost: known(90_000n),
      value: known(95_000n),
      unrealized: known(5_000n),
      quote: { quote: dollar, role: 'current' },
    })
    // Una deuda se muestra en positivo; que haya subido es una pérdida.
    expect(of('mortgage')).toMatchObject({
      cost: known(3_900_000n),
      value: known(4_000_000n),
      unrealized: known(-100_000n),
    })
    expect(of('dollarCard')).toMatchObject({ cost: known(8_000n), value: known(9_500n), unrealized: known(-1_500n) })
    // Sin cotización se conoce lo que costó, no lo que vale.
    expect(of('euros')).toMatchObject({
      cost: known(50_000n),
      value: unknown('fx_missing'),
      unrealized: unknown('fx_missing'),
      quote: null,
    })
    expect(fxUnrealized).toEqual(estimated(3_500n, 'fx_missing'))
    expect(ufUnrealized).toEqual(known(-100_000n))
    const [hidden] = view(basis([holding('dollars', 10n, 10n, false)])).valuations
    expect(hidden).toMatchObject({ balance: unknown('opening_unknown'), cost: unknown('opening_unknown') })
  })

  it('un saldo en cero no necesita cotización', () => {
    const result = view(basis([holding('bank', 1_000n), holding('dollars', 0n, 0n)], {}, { officialQuotes: [] }))
    expect(result.netWorth).toEqual(known(1_000n))
    expect(result.fxUnrealized).toEqual(known(0n))
    expect(result.quotes).toEqual([])
  })

  it('el dólar del viernes vale el domingo como referencia, con su motivo', () => {
    const sunday = { today: '2026-01-18', officialQuotes: [dollar] }
    const result = view(basis([holding('dollars', 10_000n, 90_000n)], {}, sunday))
    expect(result.netWorth).toEqual(estimated(95_000n, 'reference_quote'))
    expect(result.quotes).toEqual([{ quote: dollar, role: 'reference' }])
  })

  it('una salida sin costo conocido deja desconocido solo el resultado de su unidad', () => {
    const input = basis(holdings, { expense: 10_000n })
    const { month } = view({ ...input, month: { ...input.month, unmeasuredFx: [idOf('dollars')] } })
    expect(month.fxRealized).toEqual(unknown('opening_unknown'))
    expect(month.ufRealized).toEqual(known(0n))
    expect(month.expense).toEqual(known(10_000n))
  })

  it('un fallo de lectura se informa, sin un resumen parcial', async () => {
    expect(await readOverview({ overviewBasis: async () => fail('unavailable') })).toEqual(fail('unavailable'))
    expect(await readOverview({ overviewBasis: async () => ok(basis(holdings)) })).toMatchObject({ ok: true })
  })
})

describe('evolución mensual', () => {
  const month = (from: string, to: string, system: Partial<Record<SystemAccountRole, bigint>>, extra = {}) => ({
    ...basis([], system).month,
    from,
    to,
    ...extra,
  })

  it('cada mes separa el resultado ordinario del cambio y de la UF, y conserva su propia cobertura', async () => {
    const months = [
      month('2025-12-01', '2025-12-31', { income: -10n, fx_gain: -4n }, { unmeasuredFx: [idOf('dollars')] }),
      month('2026-01-01', TODAY, { income: -100n, expense: 130n, fx_loss: 7n, uf_gain: -3n, rounding_loss: 1n }),
    ]
    const trendBasis = vi.fn(async () => ok({ bookUnit: 'CLP' as const, months }))
    const trend = expectOk(await readTrend({ months: 2 }, { trendBasis }))
    expect(trend).toEqual([
      {
        from: '2025-12-01',
        to: '2025-12-31',
        income: known(10n),
        expense: known(0n),
        result: known(10n),
        fxRealized: unknown('opening_unknown'),
        ufRealized: known(0n),
        ufRounding: known(0n),
      },
      {
        from: '2026-01-01',
        to: TODAY,
        income: known(100n),
        expense: known(130n),
        result: known(-30n),
        fxRealized: known(-7n),
        ufRealized: known(3n),
        ufRounding: known(-1n),
      },
    ])
    expect(await readTrend({ months: 25 }, { trendBasis })).toEqual(fail('invalid_input'))
    expect(trendBasis).toHaveBeenCalledTimes(1)
    expect(await readTrend({ months: 2 }, { trendBasis: async () => fail('unavailable') })).toEqual(fail('unavailable'))
  })
})
