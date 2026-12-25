import type { LedgerReader } from '@/application/ports'
import {
  type AccountSummary,
  type AccountValuation,
  fail,
  type MeasuredMoney,
  type Movement,
  money,
  ok,
  type PeriodResult,
  PRODUCT_CLASS,
} from '@/contracts'
import {
  DEMO_ACCOUNTS,
  DEMO_MOVEMENTS,
  DEMO_OPENED_ON,
  DEMO_TODAY,
  DEMO_USD_CLP,
  DEMO_USD_QUOTE,
  type DemoAccount,
} from './demo-data'

const RESERVED = 1_500_000n
const COMMITTED = 912_400n
/** Diferencia sin realizar de la única cuenta en dólares. */
const FX_UNREALIZED = 37_500n
const LIQUID_KINDS = new Set(['checking', 'demand', 'cash', 'savings'])

const known = (minor: bigint): MeasuredMoney => ({ state: 'known', value: money('CLP', minor) })

// USD tiene 2 decimales y CLP ninguno. Los saldos de demostración dan conversiones exactas.
const toBase = (account: DemoAccount, balance: bigint) =>
  account.unit === 'USD' ? (balance * DEMO_USD_CLP) / 100n : balance

function summary(account: DemoAccount): AccountSummary {
  const { balance, unit } = account
  const measured = (value: bigint, valueUnit: typeof unit): MeasuredMoney =>
    account.outdated
      ? { state: 'estimated', value: money(valueUnit, value), reasons: ['source_outdated'] }
      : { state: 'known', value: money(valueUnit, value) }
  const unknown: MeasuredMoney = { state: 'unknown', reasons: ['opening_unknown'] }
  return {
    id: account.id,
    name: account.name,
    institution: account.institution,
    productKind: account.productKind,
    unit,
    balance: balance === null ? unknown : measured(balance, unit),
    baseBalance:
      balance === null
        ? unknown
        : unit === 'USD'
          ? { state: 'estimated', value: money('CLP', toBase(account, balance)), reasons: ['reference_quote'] }
          : measured(toBase(account, balance), 'CLP'),
    baseQuote: balance !== null && unit === 'USD' ? DEMO_USD_QUOTE : null,
    status: 'open',
    lastPostedOn: account.lastPostedOn,
  }
}

function valuation(account: DemoAccount): AccountValuation[] {
  const { balance, baseBalance: value, baseQuote: quote } = summary(account)
  if (account.unit !== 'USD' || value.state === 'unknown') return []
  const cost = known(BigInt(value.value.minor) - FX_UNREALIZED)
  const unrealized: MeasuredMoney = { ...value, value: money('CLP', FX_UNREALIZED) }
  return [{ accountId: account.id, unit: account.unit, balance, cost, value, unrealized, quote }]
}

const sum = (values: bigint[]) => values.reduce((total, value) => total + value, 0n)

function totals() {
  const valued = DEMO_ACCOUNTS.flatMap((account) =>
    account.balance === null ? [] : [{ account, base: toBase(account, account.balance) }],
  )
  const liquid = sum(valued.filter((v) => LIQUID_KINDS.has(v.account.productKind)).map((v) => v.base))
  const isDebt = (v: (typeof valued)[number]) => PRODUCT_CLASS[v.account.productKind] === 'liability'
  const liabilities = sum(valued.filter(isDebt).map((v) => v.base))
  const assets = sum(valued.filter((v) => !isDebt(v)).map((v) => v.base))
  return { liquid, assets, liabilities, netWorth: assets - liabilities }
}

/** Un total con su cobertura: los motivos son los de las cuentas que lo componen. */
function covered(total: bigint, accounts: readonly DemoAccount[]): MeasuredMoney {
  const reasons = new Set(
    accounts.map(summary).flatMap(({ baseBalance }) => (baseBalance.state === 'known' ? [] : baseBalance.reasons)),
  )
  return reasons.size === 0 ? known(total) : { state: 'estimated', value: money('CLP', total), reasons: [...reasons] }
}

function monthTotal(filter: (movement: Movement) => boolean) {
  return sum(
    DEMO_MOVEMENTS.filter(
      (m) => m.occurredOn.startsWith(DEMO_TODAY.slice(0, 7)) && m.postedOn && m.status !== 'reversed' && filter(m),
    ).map((m) => BigInt(m.amount.minor)),
  )
}

const MONTH = { from: `${DEMO_TODAY.slice(0, 7)}-01`, to: DEMO_TODAY }

function demoMonth(): PeriodResult {
  const income = monthTotal((m) => m.kind === 'income')
  const expense = -monthTotal((m) => m.kind === 'expense' || m.kind === 'refund')
  return {
    ...MONTH,
    income: known(income),
    expense: known(expense),
    result: known(income - expense),
    fxRealized: known(0n),
    ufRealized: known(0n),
    ufRounding: known(0n),
  }
}

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export type Scenario = 'normal' | 'vacio' | 'error' | 'lento'

/** Sustituto de `LedgerReader` mientras no exista persistencia. Se reemplaza en `reader.ts`. */
export function demoReader(scenario: Scenario = 'normal'): LedgerReader {
  const accounts = scenario === 'vacio' ? [] : DEMO_ACCOUNTS
  const movements = scenario === 'vacio' ? [] : DEMO_MOVEMENTS
  const answer = async <T>(value: T) => {
    if (scenario === 'lento') await new Promise((resolve) => setTimeout(resolve, 2000))
    return scenario === 'error' ? fail('unavailable') : ok(value)
  }

  return {
    accounts: () => answer(accounts.map(summary)),
    balanceCuts: () => answer([]),
    account: async (id) => {
      const account = accounts.find((candidate) => candidate.id === id)
      if (account === undefined) return fail('not_found')
      return answer({
        account: summary(account),
        openedOn: DEMO_OPENED_ON,
        closedOn: null,
        openingKnown: account.balance !== null,
      })
    },
    entry: async () => fail('not_found'),
    entryDetail: async () => fail('not_found'),
    // La demostración es de solo lectura: no hay saldos base sobre los que construir operaciones.
    operationBasis: async () => fail('unavailable'),
    quoteBasis: async () => fail('unavailable'),
    recorded: async () => fail('unavailable'),
    movements: (query) => {
      const search = query.search ? fold(query.search) : null
      const matches = movements.filter(
        (m) =>
          (!query.accountId || m.accountId === query.accountId) &&
          (!query.status || m.status === query.status) &&
          (!query.from || m.occurredOn >= query.from) &&
          (!query.to || m.occurredOn <= query.to) &&
          (!search || fold(`${m.description} ${m.category ?? ''}`).includes(search)),
      )
      const start = /^\d{1,6}$/.test(query.cursor ?? '') ? Number.parseInt(query.cursor as string, 10) : 0
      const end = start + query.limit
      return answer({ items: matches.slice(start, end), nextCursor: end < matches.length ? String(end) : null })
    },
    // La demostración solo tiene movimientos del mes en curso: no inventa meses anteriores.
    trend: () => answer(scenario === 'vacio' ? [] : [demoMonth()]),
    overview: () => {
      const base = { generatedAt: `${DEMO_TODAY}T12:00:00Z`, today: DEMO_TODAY, baseUnit: 'CLP' as const }
      if (scenario === 'vacio') {
        const unknown: MeasuredMoney = { state: 'unknown', reasons: ['not_tracked'] }
        return answer({
          ...base,
          liquid: unknown,
          reserved: unknown,
          committed: unknown,
          free: unknown,
          netWorth: unknown,
          assets: unknown,
          liabilities: unknown,
          fxUnrealized: unknown,
          ufUnrealized: unknown,
          quotes: [],
          valuations: [],
          month: {
            ...MONTH,
            income: unknown,
            expense: unknown,
            result: unknown,
            fxRealized: unknown,
            ufRealized: unknown,
            ufRounding: unknown,
          },
          reviewCount: 0,
        })
      }
      const { liquid, assets, liabilities, netWorth } = totals()
      return answer({
        ...base,
        // El total incluye dólares valorizados con una cotización de referencia.
        liquid: { state: 'estimated', value: money('CLP', liquid), reasons: ['reference_quote'] },
        reserved: known(RESERVED),
        committed: { state: 'estimated', value: money('CLP', COMMITTED), reasons: ['pending_review'] },
        free: {
          state: 'estimated',
          value: money('CLP', liquid - RESERVED - COMMITTED),
          reasons: ['pending_review', 'reference_quote'],
        },
        netWorth: {
          state: 'estimated',
          value: money('CLP', netWorth),
          reasons: ['opening_unknown', 'source_outdated', 'reference_quote'],
        },
        assets: covered(
          assets,
          accounts.filter((a) => PRODUCT_CLASS[a.productKind] === 'asset'),
        ),
        liabilities: covered(
          liabilities,
          accounts.filter((a) => PRODUCT_CLASS[a.productKind] === 'liability'),
        ),
        fxUnrealized: { state: 'estimated', value: money('CLP', FX_UNREALIZED), reasons: ['reference_quote'] },
        // La demostración no tiene saldos en UF: el reajuste es un cero conocido, no un dato faltante.
        ufUnrealized: known(0n),
        quotes: [DEMO_USD_QUOTE],
        valuations: accounts.flatMap(valuation),
        month: demoMonth(),
        reviewCount: movements.filter((m) => m.status === 'needs_review').length,
      })
    },
  }
}
