import { openAccount } from '@/application/accounts'
import { recordInstallmentPurchase, recordStatement, setCardTerms } from '@/application/cards'
import { payLoanInstallment } from '@/application/loans'
import { resolveOccurrence, saveGoal, saveRecurrence, setLoanSchedule, setReserve } from '@/application/planning'
import type { SaldoSession } from '@/application/ports'
import { recordMovement } from '@/application/record-operation'
import {
  type AccountId,
  type CalendarDate,
  type CategoryId,
  type EntryId,
  type Goal,
  type LoanInstallment,
  type Money,
  money,
  type OccurrenceResolution,
  type OpenAccount,
  type RecordOperation,
  type RecurrenceTerms,
  type Result,
} from '@/contracts'
import { addDays, dayOf, monthsAfter, nextOnDay } from '@/domain/credit/calendar'

/*
 * Seis meses de finanzas inventadas alrededor de `today`, para recorrer la aplicación completa. Ningún importe, banco ni
 * comercio es real. Todo entra por los casos de uso, con claves fijas: repetirlo con el mismo `today` no agrega nada.
 *
 * Las fechas se definen por su distancia a `today`, así que siempre hay algo vencido, algo por vencer y un sueldo por llegar.
 */

/** Una operación sin lo que es igual en todas. */
type Details = RecordOperation extends infer O
  ? O extends RecordOperation
    ? Omit<O, 'idempotency' | 'occurredOn' | 'postedOn' | 'description' | 'fxQuotes'>
    : never
  : never

const MONTHS = 6
const clp = (minor: number | bigint) => money('CLP', BigInt(minor))
const key = (reference: string) =>
  ({ source: 'manual', connectionId: null, reference: `escenario:${reference}` }) as const

function must<T>(result: Result<T>, step: string): T {
  if (result.ok) return result.value
  throw new Error(`El escenario falló en «${step}»: ${result.error.code} ${result.error.detail ?? ''}`)
}

const ACCOUNTS = {
  checking: { name: 'Cuenta corriente', productKind: 'checking', openingBalance: clp(620_000) },
  demand: { name: 'Cuenta vista', productKind: 'demand', openingBalance: clp(85_000) },
  savings: { name: 'Ahorro', productKind: 'savings', openingBalance: clp(1_600_000) },
  dollars: { name: 'Cuenta en dólares', productKind: 'demand', openingBalance: money('USD', 80_000n) },
  cash: { name: 'Efectivo', productKind: 'cash', openingBalance: clp(30_000) },
  card: { name: 'Tarjeta de crédito', productKind: 'credit_card', openingBalance: clp(96_400) },
  loan: { name: 'Crédito de consumo', productKind: 'consumer_loan', openingBalance: clp(1_800_000) },
} satisfies Record<string, Pick<OpenAccount, 'name' | 'productKind'> & { openingBalance: Money }>
type AccountName = keyof typeof ACCOUNTS

/** `in` es cuándo toca la próxima vez, o la última si es negativo, en días desde hoy. */
type Recurring = {
  slug: string
  kind?: 'income'
  description: string
  account: AccountName
  category: string
  amount: number
  /** Importe que cambia cada mes: `amount` es la estimación. */
  variable?: true
  in: number
}
const RECURRING: Recurring[] = [
  {
    slug: 'sueldo',
    kind: 'income',
    description: 'Sueldo',
    account: 'checking',
    category: 'Sueldo',
    amount: 1_480_000,
    in: 11,
  },
  {
    slug: 'arriendo',
    description: 'Arriendo',
    account: 'checking',
    category: 'Arriendo o dividendo',
    amount: 480_000,
    in: -9,
  },
  {
    slug: 'comunes',
    description: 'Gastos comunes',
    account: 'checking',
    category: 'Servicios básicos',
    amount: 72_500,
    in: -4,
  },
  {
    slug: 'internet',
    description: 'Internet y teléfono',
    account: 'checking',
    category: 'Internet y teléfono',
    amount: 29_990,
    in: 5,
  },
  {
    slug: 'luz',
    description: 'Luz y agua',
    account: 'checking',
    category: 'Servicios básicos',
    amount: 52_000,
    variable: true,
    in: 9,
  },
  { slug: 'gimnasio', description: 'Gimnasio', account: 'checking', category: 'Suscripciones', amount: 27_900, in: -2 },
  {
    slug: 'series',
    description: 'Series y películas',
    account: 'card',
    category: 'Suscripciones',
    amount: 9_990,
    in: -12,
  },
  { slug: 'musica', description: 'Música', account: 'card', category: 'Suscripciones', amount: 5_490, in: 3 },
]

/** Compras de cada mes, `ago` días antes del mismo día de ese mes. */
const MONTHLY: {
  slug: string
  description: string
  account: AccountName
  category: string
  amount: number
  ago: number
}[] = [
  { slug: 'super-1', description: 'Supermercado', account: 'card', category: 'Supermercado', amount: 84_350, ago: 3 },
  { slug: 'super-2', description: 'Supermercado', account: 'card', category: 'Supermercado', amount: 69_180, ago: 17 },
  {
    slug: 'restaurante',
    description: 'Restaurante',
    account: 'card',
    category: 'Restaurantes',
    amount: 32_400,
    ago: 8,
  },
  {
    slug: 'combustible',
    description: 'Combustible',
    account: 'card',
    category: 'Combustible',
    amount: 38_000,
    ago: 15,
  },
  { slug: 'farmacia', description: 'Farmacia', account: 'checking', category: 'Farmacia', amount: 14_790, ago: 13 },
  {
    slug: 'transporte',
    description: 'Carga de transporte',
    account: 'demand',
    category: 'Transporte público',
    amount: 22_000,
    ago: 6,
  },
  { slug: 'feria', description: 'Feria', account: 'cash', category: 'Alimentación', amount: 26_500, ago: 5 },
]
const TRANSFERS: { slug: string; description: string; to: AccountName; amount: number; ago: number }[] = [
  { slug: 'ahorro', description: 'Ahorro del mes', to: 'savings', amount: 120_000, ago: 1 },
  { slug: 'giro', description: 'Giro en cajero', to: 'cash', amount: 30_000, ago: 7 },
  { slug: 'traspaso', description: 'Traspaso a cuenta vista', to: 'demand', amount: 25_000, ago: 16 },
]

/** El mismo día de los últimos `MONTHS` meses, del más antiguo al más reciente, sin pasar de hoy. */
function pastDates(day: CalendarDate, from: CalendarDate, today: CalendarDate) {
  const dates = Array.from({ length: MONTHS + 2 }, (_, i) => monthsAfter(day, i - MONTHS - 1, dayOf(day)))
  return dates.filter((date) => date > from && date <= today)
}

/** Siempre el mismo importe para el mismo mes, hasta 12 % distinto del habitual. */
const vary = (amount: number, month: number) => Math.round((amount * (100 + ((month * 7) % 5) * 6 - 12)) / 100)

/** Cuota fija con interés mensual sobre el capital pendiente; la última ajusta el redondeo. */
function installmentsFor(principal: bigint, dates: readonly CalendarDate[], firstNumber: number): LoanInstallment[] {
  const FIXED = 113_300n
  const INSURANCE = 2_900n
  let left = principal
  return dates.map((dueOn, i) => {
    const interest = (left * 135n + 5_000n) / 10_000n
    const paid = i === dates.length - 1 ? left : FIXED - interest
    left -= paid
    const breakdown = { principal: clp(paid), interest: clp(interest), fees: clp(0), insurance: clp(INSURANCE) }
    return { number: firstNumber + i, dueOn, total: clp(paid + interest + INSURANCE), breakdown }
  })
}

export async function loadScenario(session: SaldoSession, today: CalendarDate): Promise<void> {
  const { reader, ledger, reviews, categories, cards, planning } = session
  const ports = { reader, ledger, review: reviews, categories }
  const from = monthsAfter(today, -MONTHS, dayOf(today))
  const openedOn = monthsAfter(from, 0, 1)

  const accounts = {} as Record<AccountName, AccountId>
  for (const [name, account] of Object.entries(ACCOUNTS)) {
    const institution = name === 'cash' ? null : 'Banco Ejemplo'
    const request = { ...account, institution, unit: account.openingBalance.unit, openedOn, fxQuotes: [] }
    accounts[name as AccountName] = must(
      await openAccount({ idempotency: key(`cuenta-${name}`), ...request }, session),
      account.name,
    ).accountId
  }
  const known = must(await categories.list(), 'categorías')
  const categoryOf = (name: string): CategoryId => {
    const category = known.find((item) => item.name === name)
    if (category === undefined) throw new Error(`Falta la categoría «${name}»`)
    return category.id
  }

  /** Todo lo que ya ocurrió, para registrarlo en orden de fecha. */
  const history: { on: CalendarDate; run: () => Promise<unknown> }[] = []
  /** Lo que cambió la deuda de la tarjeta: los cargos suman y los pagos restan. */
  const onCard: { on: CalendarDate; amount: bigint }[] = []

  const record = async (
    reference: string,
    on: CalendarDate,
    description: string,
    details: Details,
    category?: string,
  ) => {
    const base = { idempotency: key(reference), occurredOn: on, postedOn: on, description, fxQuotes: [] }
    const operation = { ...base, ...details } as RecordOperation
    const splits =
      category !== undefined && 'amount' in operation
        ? [{ categoryId: categoryOf(category), amount: operation.amount }]
        : []
    const outcome = must(await recordMovement({ operation, splits }, ports), reference)
    if (outcome.state !== 'posted') throw new Error(`El escenario dejó en revisión «${reference}»`)
    if (outcome.classification !== null) must(outcome.classification, `categoría de ${reference}`)
    return outcome.posted.entryId
  }
  const spend = (
    reference: string,
    on: CalendarDate,
    item: { kind?: 'income'; description: string; account: AccountName; category: string },
    amount: Money,
  ) => {
    if (item.account === 'card') onCard.push({ on, amount: BigInt(amount.minor) })
    const details: Details = { type: item.kind ?? 'expense', accountId: accounts[item.account], amount }
    return () => record(reference, on, item.description, details, item.category)
  }

  // Pagos e ingresos que se repiten. El último de gastos comunes queda vencido y sin indicar qué pasó; el último gimnasio ya
  // se pagó y falta vincularlo; el último mes de series fue gratis y se omitió.
  for (const item of RECURRING) {
    const next = addDays(today, item.in)
    const dates = pastDates(next, from, today)
    const terms: RecurrenceTerms = {
      ...{ kind: item.kind ?? 'expense', description: item.description, accountId: accounts[item.account] },
      ...{ categoryId: categoryOf(item.category), unit: 'CLP', toleranceDays: 3, startsOn: dates[0] ?? next },
      expected: item.variable
        ? { kind: 'variable', estimate: clp(item.amount) }
        : { kind: 'fixed', amount: clp(item.amount) },
      frequency: { period: 'month', every: 1, day: dayOf(next) },
    }
    const { recurrenceId } = must(
      await saveRecurrence({ idempotency: key(`recurrencia-${item.slug}`), recurrenceId: null, ...terms }, session),
      item.description,
    )
    const resolve = async (expectedOn: CalendarDate, month: number | string, resolution: OccurrenceResolution) =>
      must(
        await resolveOccurrence(
          { idempotency: key(`ocurrencia-${item.slug}-${month}`), recurrenceId, expectedOn, resolution },
          session,
        ),
        item.description,
      )
    for (const [month, on] of dates.entries()) {
      const last = month === dates.length - 1
      if (item.slug === 'comunes' && last) continue
      if (item.slug === 'series' && last) {
        history.push({ on, run: () => resolve(on, month, { state: 'skipped', note: 'Mes gratis' }) })
        continue
      }
      const amount = clp(item.variable ? vary(item.amount, month) : item.amount)
      const pay = spend(`${item.slug}-${month}`, on, item, amount)
      const linked = !(item.slug === 'gimnasio' && last)
      history.push({
        on,
        run: async () => {
          const entryId: EntryId = await pay()
          if (linked) await resolve(on, month, { state: 'settled', entryId })
        },
      })
    }
    // Llegó la cuenta: ya se conoce su fecha y su importe.
    if (item.variable)
      await resolve(next, 'próxima', { state: 'confirmed', date: addDays(next, 1), amount: clp(54_310) })
  }

  for (const item of MONTHLY) {
    for (const [month, on] of pastDates(addDays(today, -item.ago), from, today).entries()) {
      history.push({ on, run: spend(`${item.slug}-${month}`, on, item, clp(vary(item.amount, month))) })
    }
  }
  for (const { slug, description, to, amount, ago } of TRANSFERS) {
    for (const [month, on] of pastDates(addDays(today, -ago), from, today).entries()) {
      const moved = { amountOut: clp(amount), amountIn: clp(amount), fee: null }
      const details: Details = {
        type: 'own_transfer',
        fromAccountId: accounts.checking,
        toAccountId: accounts[to],
        ...moved,
      }
      history.push({ on, run: () => record(`${slug}-${month}`, on, description, details) })
    }
  }
  const abroad = { description: 'Programa de edición', account: 'dollars', category: 'Suscripciones' } as const
  for (const [month, on] of pastDates(addDays(today, -20), from, today).entries()) {
    if (month % 2 === 1) history.push({ on, run: spend(`dolares-${month}`, on, abroad, money('USD', 1_499n)) })
  }

  // Tarjeta: seis estados de cuenta. Los anteriores se pagaron completos a su vencimiento y el último está por vencer.
  const closingDay = dayOf(addDays(today, -10))
  const dueDay = dayOf(addDays(today, 8))
  const closings = pastDates(addDays(today, -10), from, today)
  const terms = { effectiveFrom: openedOn, creditLimit: clp(1_500_000), closingDay, dueDay }
  must(await setCardTerms({ idempotency: key('tarjeta'), accountId: accounts.card, ...terms }, session), 'tarjeta')

  const COUNT = 6
  const SHARE = 99_990n
  const firstClosingOn = closings[2] ?? today
  const boughtOn = addDays(firstClosingOn, -6)
  onCard.push({ on: boughtOn, amount: SHARE * BigInt(COUNT) })
  history.push({
    on: boughtOn,
    run: async () => {
      const amount = clp(SHARE * BigInt(COUNT))
      const operation: RecordOperation = {
        ...{
          idempotency: key('notebook'),
          occurredOn: boughtOn,
          postedOn: boughtOn,
          description: 'Notebook en cuotas',
        },
        ...{ fxQuotes: [], type: 'expense', accountId: accounts.card, amount },
      }
      const splits = [{ categoryId: categoryOf('Hogar'), amount }]
      const bought = must(
        await recordInstallmentPurchase({ operation, splits, count: COUNT, firstClosingOn }, { cards, ...ports }),
        'compra en cuotas',
      )
      if (bought.state !== 'posted' || bought.installments === null)
        throw new Error('La compra en cuotas no se registró')
      must(bought.installments, 'cuotas')
    },
  })
  for (const [month, closingOn] of closings.entries()) {
    const owed = onCard
      .filter(({ on }) => on <= closingOn)
      .reduce((sum, { amount }) => sum + amount, BigInt(ACCOUNTS.card.openingBalance.minor))
    // Cuotas que todavía no se cobran a este cierre.
    const billed = Math.max(0, month - closings.indexOf(firstClosingOn) + 1)
    const deferred = boughtOn <= closingOn ? SHARE * BigInt(Math.max(0, COUNT - billed)) : 0n
    const total = owed - deferred
    const dueOn = nextOnDay(closingOn, dueDay)
    const statement = { closingOn, dueOn, total: clp(total), minimum: clp(total / 20n) }
    must(
      await recordStatement({ idempotency: key(`estado-${month}`), accountId: accounts.card, ...statement }, session),
      `estado de cuenta ${month}`,
    )
    if (dueOn > today) continue
    onCard.push({ on: dueOn, amount: -total })
    const paid = { amountOut: clp(total), amountIn: clp(total), fee: null }
    const details: Details = {
      type: 'debt_payment',
      fromAccountId: accounts.checking,
      toAccountId: accounts.card,
      ...paid,
    }
    history.push({ on: dueOn, run: () => record(`pago-tarjeta-${month}`, dueOn, 'Pago de la tarjeta', details) })
  }

  // Crédito: de 24 cuotas, la 7 fue la primera después de abrir la cuenta. Cada pago separa capital, interés y seguro.
  const nextDue = addDays(today, 6)
  const paidOn = pastDates(nextDue, from, today)
  const dueDates = Array.from({ length: 18 }, (_, i) => monthsAfter(nextDue, i - paidOn.length, dayOf(nextDue)))
  const installments = installmentsFor(BigInt(ACCOUNTS.loan.openingBalance.minor), dueDates, 7)
  must(
    await setLoanSchedule(
      { idempotency: key('credito'), accountId: accounts.loan, asOf: openedOn, source: 'issuer', installments },
      session,
    ),
    'calendario del crédito',
  )
  for (const { number, dueOn, total } of installments.slice(0, paidOn.length)) {
    history.push({
      on: dueOn,
      run: async () => {
        const payment = { fromAccountId: accounts.checking, paid: total, fee: null, breakdown: null }
        const outcome = must(
          await payLoanInstallment(
            {
              ...{ idempotency: key(`cuota-${number}`), accountId: accounts.loan, number, ...payment },
              ...{ occurredOn: dueOn, postedOn: dueOn, description: `Cuota ${number} de 24` },
            },
            { planning, ...ports },
          ),
          `cuota ${number}`,
        )
        if (outcome.settlement === null) throw new Error(`La cuota ${number} quedó en revisión`)
        must(outcome.settlement, `cuota ${number}`)
      },
    })
  }

  for (const { run } of history.sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0))) await run()

  // Un pago anual que todavía no tiene historia, con parte de su importe ya reservado.
  const insuredOn = addDays(today, 20)
  const insurance = must(
    await saveRecurrence(
      {
        ...{
          idempotency: key('recurrencia-seguro'),
          recurrenceId: null,
          kind: 'expense',
          unit: 'CLP',
          toleranceDays: 5,
        },
        ...{ description: 'Seguro del auto', accountId: accounts.checking, categoryId: categoryOf('Transporte') },
        ...{ expected: { kind: 'fixed', amount: clp(268_000) }, startsOn: insuredOn },
        frequency: { period: 'month', every: 12, day: dayOf(insuredOn) },
      },
      session,
    ),
    'seguro',
  )
  const goals: (Pick<Goal, 'name' | 'target' | 'targetOn' | 'covers'> & {
    slug: string
    in: AccountName
    reserved: Money
  })[] = [
    {
      ...{ slug: 'emergencia', name: 'Fondo de emergencia', target: clp(4_000_000), covers: null },
      ...{ targetOn: monthsAfter(today, 12, dayOf(today)), in: 'savings', reserved: clp(1_500_000) },
    },
    {
      ...{ slug: 'viaje', name: 'Viaje al sur', target: clp(900_000), covers: null },
      ...{ targetOn: monthsAfter(today, 5, dayOf(today)), in: 'savings', reserved: clp(350_000) },
    },
    {
      ...{ slug: 'seguro', name: 'Seguro del auto', target: clp(268_000), targetOn: insuredOn },
      ...{
        covers: { kind: 'recurrence', recurrenceId: insurance.recurrenceId },
        in: 'checking',
        reserved: clp(180_000),
      },
    },
  ]
  for (const { slug, in: account, reserved, ...goal } of goals) {
    const { goalId } = must(
      await saveGoal({ idempotency: key(`meta-${slug}`), goalId: null, ...goal }, session),
      goal.name,
    )
    const reserve = { goalId, accountId: accounts[account], amount: reserved }
    must(await setReserve({ idempotency: key(`reserva-${slug}`), ...reserve }, session), `reserva para ${goal.name}`)
  }
}
