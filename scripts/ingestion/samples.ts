import { openAccount } from '@/application/accounts'
import type { SaldoSession } from '@/application/ports'
import { type CalendarDate, type Money, type Movement, type MovementPage, money, type Result } from '@/contracts'
import { addDays, monthsAfter } from '@/domain/credit/calendar'
import { installmentsOf } from '@/domain/credit/installments'
import type { SimulatedMail } from '@/infrastructure/ingestion/mail/simulated'
import {
  type AccountStatement,
  accountPdf,
  accountRows,
  type CardCharge,
  type CardStatement,
  cardPdf,
  cardRows,
  csv,
  ofx,
  workbook,
} from './documents'

/*
 * Documentos y avisos ficticios que corresponden al escenario local: repiten lo que ya está registrado, para conciliarlo, y
 * agregan movimientos nuevos. Ningún importe, comercio ni persona es real.
 */

export type Samples = {
  readonly files: readonly { readonly name: string; readonly bytes: Uint8Array }[]
  readonly mails: readonly SimulatedMail[]
}

const ACCOUNT = '0012340099'
const CARD = '4321'

function must<T>(result: Result<T>, step: string): T {
  if (result.ok) return result.value
  throw new Error(`No se pudieron preparar los documentos en «${step}»: ${result.error.code}`)
}

async function movementsOf(
  { reader }: SaldoSession,
  accountId: Movement['accountId'],
  from: CalendarDate,
  to: CalendarDate,
) {
  const query = { accountId, status: null, from, to, search: null, limit: 100 }
  const items: Movement[] = []
  let cursor: string | null = null
  do {
    const page: MovementPage = must(await reader.movements({ ...query, cursor }), 'movimientos')
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor !== null)
  return items.filter(({ status }) => status === 'confirmed').reverse()
}

/** En pesos no hay decimales, y un importe ficticio cabe de sobra en un número. */
const pesos = ({ minor }: Money) => Number(minor)

/** Como lo escribiría el banco: en mayúsculas y con su propia glosa. */
function wordingOf({ kind, description, amount }: Movement): string {
  const text = description.toUpperCase()
  if (kind === 'debt_payment') return /TARJETA/.test(text) ? 'PAGO TARJETA DE CREDITO' : `PAGO CREDITO ${text}`
  if (kind === 'own_transfer') return /GIRO/.test(text) ? text : `TRASPASO A: ${text}`
  return pesos(amount) < 0 ? `PAGO: ${text}` : `ABONO ${text}`
}

async function accountStatement(session: SaldoSession, today: CalendarDate): Promise<AccountStatement> {
  const account = must(await session.reader.accounts(), 'cuentas').find(({ productKind }) => productKind === 'checking')
  if (account?.balance.state !== 'known') throw new Error('Falta la cuenta corriente del escenario')
  const known = (await movementsOf(session, account.id, addDays(today, -30), today)).map((movement) => ({
    on: movement.postedOn ?? movement.occurredOn,
    ...{ description: wordingOf(movement), amount: pesos(movement.amount) },
  }))
  const added = [
    { on: addDays(today, -9), description: 'TRASPASO A: PERSONA INVENTADA', amount: -35_000 },
    { on: addDays(today, -9), description: 'TRASPASO A: PERSONA INVENTADA', amount: -35_000 },
    { on: addDays(today, -6), description: 'TRASPASO DE: OTRA PERSONA', amount: 45_000 },
    { on: addDays(today, -4), description: 'PAGO: LIBRERIA FICTICIA', amount: -18_990 },
    // Cumple el pago de gastos comunes que el escenario deja vencido.
    { on: addDays(today, -3), description: 'PAGO: GASTOS COMUNES', amount: -72_500 },
    { on: addDays(today, -2), description: 'COMISION MANTENCION', amount: -2_990 },
  ]
  const opening = pesos(account.balance.value) - known.reduce((sum, { amount }) => sum + amount, 0)
  const movements = [...known, ...added].sort((a, b) => a.on.localeCompare(b.on))
  return { issuedOn: today, account: ACCOUNT, opening, movements }
}

async function cardStatement(session: SaldoSession): Promise<CardStatement> {
  const [card] = must(await session.cards.basis({ accountId: null }), 'tarjeta').filter(
    ({ account }) => account.unit === 'CLP',
  )
  if (card === undefined || card.statement === null) throw new Error('Falta la tarjeta del escenario')
  const { closingOn, dueOn, total, minimum } = card.statement
  const previous = monthsAfter(closingOn, -1, Number(closingOn.slice(8)))
  const planned = new Set(card.plans.map(({ entryId }) => entryId as string))
  const items = await movementsOf(session, card.account.accountId, addDays(previous, 1), closingOn)
  const charges: CardCharge[] = items
    .filter(({ entryId }) => entryId !== null && !planned.has(entryId))
    .map(({ occurredOn, description, amount }) => ({ on: occurredOn, description, amount: -pesos(amount) }))
  for (const plan of card.plans) {
    const due = installmentsOf(plan, card.terms).find((installment) => installment.closingOn === closingOn)
    if (due === undefined) continue
    const { number, count, amount } = due
    const installment = { number, count, price: pesos(plan.amount) }
    charges.push({ on: plan.occurredOn, description: plan.description, amount: pesos(amount), installment })
  }
  const pending = pesos(total) - charges.reduce((sum, { amount }) => sum + amount, 0)
  return { closingOn, dueOn, card: CARD, pending, minimum: minimum === null ? 0 : pesos(minimum), charges }
}

const full = (date: CalendarDate) => date.split('-').reverse().join('/')

export function mailsAt(today: CalendarDate): SimulatedMail[] {
  const from = ['avisos', 'bancochile.cl'].join('@')
  const items: [days: number, subject: string, text: (on: string) => string][] = [
    [
      ...[9, 'Transferencia a Terceros'],
      () => 'Datos del destinatario\nNombre y Apellido: Persona Inventada\nBanco Ejemplo\nMonto: $35.000',
    ],
    [
      ...[4, 'Cargo en Cuenta'],
      (on) => `Se realizó una compra por $18.990 con cargo a Cuenta ****0099 en LIBRERIA FICTICIA el ${on} 13:20.`,
    ],
    [
      ...[2, 'Compra realizada con tu Tarjeta'],
      (on) =>
        `Se realizó una compra por $89.970 en 3 cuotas con cargo a Tarjeta de Crédito ****${CARD} en TIENDA IMAGINARIA el ${on} 18:05.`,
    ],
    [
      ...[1, 'Compra realizada con tu Tarjeta'],
      (on) =>
        `Se realizó una compra por US$7,99 con Tarjeta de Crédito ****${CARD} en SERVICIO EJEMPLO el ${on} 09:12.`,
    ],
    [
      ...[1, 'Compra realizada con tu Tarjeta'],
      (on) =>
        `Se realizó una compra por $12.490 con cargo a Tarjeta de Crédito ****${CARD} en CAFETERIA FICTICIA el ${on} 10:40.`,
    ],
    [
      ...[1, 'Abono en tu cuenta'],
      (on) => `Recibiste un abono por $20.000 en tu Cuenta ****0099 de Persona Ejemplo el ${on}.`,
    ],
  ] as [number, string, (on: string) => string][]
  const notices = items.map(([days, subject, text], index): SimulatedMail => {
    const on = addDays(today, -days)
    const base = { id: `ficticio-${on}-${index + 1}`, from, authenticated: true, subject }
    return { ...base, receivedAt: `${on}T23:00:00.000Z`, text: text(full(on)) }
  })
  const received = { receivedAt: `${addDays(today, -1)}T23:30:00.000Z` }
  return [
    ...notices,
    // Uno ajeno, uno que imita al banco y uno cuyo formato cambió.
    ...[
      { id: 'ficticio-personal', from: 'amistad@example.com', authenticated: true, subject: 'Almuerzo', text: 'Hola' },
      { id: 'ficticio-imitado', from, authenticated: false, subject: 'Cargo en Cuenta', text: 'compra por $1.000' },
      { id: 'ficticio-cambiado', from, authenticated: true, subject: 'Cargo en Cuenta', text: 'Ingresa para ver' },
    ].map((message) => ({ ...message, ...received })),
  ]
}

/** Prepara todo para el escenario de `today`. Abre la tarjeta en dólares que necesitan los movimientos internacionales. */
export async function samplesFor(session: SaldoSession, today: CalendarDate): Promise<Samples> {
  const openedOn = monthsAfter(today, -3, 1)
  must(
    await openAccount(
      {
        idempotency: { source: 'manual', connectionId: null, reference: 'escenario:cuenta-tarjeta-dolares' },
        ...{ name: 'Tarjeta en dólares', institution: 'Banco Ejemplo', productKind: 'credit_card', unit: 'USD' },
        ...{ openedOn, openingBalance: money('USD', 0n), fxQuotes: [] },
      },
      session,
    ),
    'tarjeta en dólares',
  )
  const account = await accountStatement(session, today)
  const card = await cardStatement(session)
  const abroad = [
    { on: addDays(card.closingOn, -5), description: 'Servicio Ejemplo', country: 'US', cents: 799 },
    { on: addDays(card.closingOn, -12), description: 'Tienda Inventada', country: 'ES', cents: 2_450 },
  ]
  return {
    files: [
      { name: 'cartola.xls', bytes: workbook({ Cartola: accountRows(account) }, 'xls') },
      { name: 'cartola.xlsx', bytes: workbook({ Cartola: accountRows(account) }, 'xlsx') },
      { name: 'cartola.csv', bytes: csv(accountRows(account)) },
      { name: 'cartola.pdf', bytes: accountPdf(account) },
      { name: 'cartola.ofx', bytes: ofx(account) },
      { name: 'tarjeta-movimientos-facturados.xls', bytes: workbook({ Facturados: cardRows(card, abroad) }, 'xls') },
      { name: 'tarjeta-estado-de-cuenta.pdf', bytes: cardPdf(card) },
    ],
    mails: mailsAt(today),
  }
}
