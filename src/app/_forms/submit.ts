import {
  closeAccount as closeAccountCase,
  openAccount as openAccountCase,
  recordBalanceCut as recordBalanceCutCase,
  recordOpening as recordOpeningCase,
} from '@/application/accounts'
import {
  answerClosingPayment as answerClosingPaymentCase,
  readCards,
  recordInstallmentPurchase,
  recordStatement as recordStatementCase,
  setCardTerms as setCardTermsCase,
  setInstallmentPlan as setInstallmentPlanCase,
} from '@/application/cards'
import { classifyEntry as classifyEntryCase } from '@/application/classify-entry'
import { entryOptions, reverseEntry as reverseEntryCase } from '@/application/entries'
import { payLoanInstallment as payLoanInstallmentCase } from '@/application/loans'
import {
  endRecurrence as endRecurrenceCase,
  resolveOccurrence as resolveOccurrenceCase,
  saveGoal as saveGoalCase,
  saveRecurrence as saveRecurrenceCase,
  setGoalStatus as setGoalStatusCase,
  setLoanSchedule as setLoanScheduleCase,
  setReserve as setReserveCase,
  settleLoanInstallment as settleLoanInstallmentCase,
} from '@/application/planning'
import type { SaldoSession } from '@/application/ports'
import { withEffectiveRate } from '@/application/quotes'
import {
  confirmReview as confirmReviewCase,
  type MovementOutcome,
  recordMovement,
} from '@/application/record-operation'
import { REVIEW_LABEL } from '@/components/forms/review-labels'
import { ERROR_MESSAGE, type FormState } from '@/components/forms/state'
import {
  type AccountId,
  AnswerClosingPaymentRequestSchema,
  ArchiveCategoryRequestSchema,
  CategoryIdSchema,
  ClassifyEntryRequestSchema,
  ClassifyStatementExpenseSchema,
  CloseAccountRequestSchema,
  CreateCategoryRequestSchema,
  DeleteUnusedAccountRequestSchema,
  EndRecurrenceRequestSchema,
  type FxQuote,
  type IdempotencyKey,
  type Money,
  OpenAccountSchema,
  RecordBalanceCutSchema,
  RecordOpeningSchema,
  type RecordOperation,
  RecordOperationSchema,
  RecordStatementRequestSchema,
  RenameCategoryRequestSchema,
  ResolveOccurrenceRequestSchema,
  type Result,
  ReverseEntryRequestSchema,
  reviewReasonOf,
  type SaldoError,
  SaveGoalRequestSchema,
  SaveRecurrenceRequestSchema,
  SetCardTermsRequestSchema,
  SetGoalStatusRequestSchema,
  SetInstallmentPlanRequestSchema,
  SetLoanScheduleRequestSchema,
  SetReserveRequestSchema,
  SettleLoanInstallmentRequestSchema,
  UNIT_CODES,
  type UnitCode,
} from '@/contracts'
import { firstClosing } from '@/domain/credit'
import { addDays } from '@/domain/credit/calendar'
import { planningOf } from '../_data/planning'
import { parseAmount, parseRate } from './parse'

/** Error de un campo, detectado antes de llamar a la sesión. */
export class Invalid extends Error {}

export const text = (form: FormData, name: string) => {
  const value = form.get(name)
  return typeof value === 'string' ? value.trim() : ''
}

export function required(form: FormData, name: string, label: string) {
  const value = text(form, name)
  if (!value) throw new Invalid(`Completa ${label}.`)
  return value
}

/** La clave nace con el formulario. El propietario nunca viaja: sale de la sesión. */
export const keyOf = (form: FormData): IdempotencyKey => ({
  source: 'manual',
  connectionId: null,
  reference: required(form, 'reference', 'el formulario; recárgalo'),
})

export function amount(form: FormData, name: string, unit: UnitCode, label: string, signed = false): Money {
  const value = parseAmount(required(form, name, label), unit)
  if (!value || (!signed && !/^[1-9]/.test(value.minor))) {
    throw new Invalid(`Escribe ${label} como ${unit === 'CLP' ? '12.500' : '12,50'}.`)
  }
  return value
}

/** Solo si la persona aporta una tasa; las cotizaciones oficiales las completa el servidor. */
export function quotes(form: FormData, field: string, unit: UnitCode, date: string): FxQuote[] {
  const written = text(form, field)
  if (!written) return []
  if (unit === 'CLP') throw new Invalid('La tasa solo se usa en cuentas que no están en pesos.')
  const rate = parseRate(written)
  if (!rate) throw new Invalid('Escribe la tasa como 950,50.')
  return [{ base: unit, quote: 'CLP', rate, date, source: 'manual', reference: null }]
}

/** Valida con el contrato. Un mensaje de zod no es legible para la persona. */
export function parsed<T>(
  schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } },
  input: unknown,
) {
  const result = schema.safeParse(input)
  if (!result.success) throw new Invalid(ERROR_MESSAGE.invalid_input)
  return result.data
}

export function outcome<T>(result: Result<T>, done: (value: T) => FormState): FormState {
  if (result.ok) return done(result.value)
  if (result.error.code === 'unavailable') return UNKNOWN
  return { status: 'error', message: messageOf(result.error) }
}

const DETAIL_MESSAGE: Record<string, string> = {
  future_date: 'Las fechas futuras no se registran: todavía no ocurrieron.',
  before_entry: 'La reversión no puede ser anterior al movimiento.',
  archived_category: 'Esa categoría está archivada.',
  before_opening:
    'Es anterior al saldo inicial de una de sus cuentas, que ya lo incluye: registrarlo lo contaría dos veces.',
}

function messageOf({ code, detail }: SaldoError) {
  if (code === 'review_required' && detail) {
    return `Todavía no se puede confirmar. ${REVIEW_LABEL[reviewReasonOf(detail)]}`
  }
  if (code === 'fx_quote_missing') {
    return 'Falta un tipo de cambio para esa fecha. Aporta la tasa o deja el saldo como desconocido.'
  }
  return (detail && DETAIL_MESSAGE[detail]) || ERROR_MESSAGE[code]
}

export const UNKNOWN: FormState = {
  status: 'unknown',
  message:
    'No sabemos si se guardó: el servicio de datos no respondió. Puedes reintentar con este mismo formulario sin duplicarlo.',
}

export type Handler = (app: SaldoSession, form: FormData) => Promise<FormState>

/** Envoltura común: la demostración no escribe y un fallo inesperado es un resultado desconocido, nunca un éxito. */
export async function submit(app: SaldoSession | null, form: FormData, handler: Handler): Promise<FormState> {
  if (!app) return { status: 'error', message: 'La demostración es de solo lectura.' }
  try {
    return await handler(app, form)
  } catch (error) {
    return error instanceof Invalid ? { status: 'error', message: error.message } : UNKNOWN
  }
}

export async function accountUnits(app: SaldoSession) {
  const accounts = await app.reader.accounts()
  if (!accounts.ok) return null
  return (form: FormData, field: string): { id: AccountId; unit: UnitCode } => {
    const account = accounts.value.find((candidate) => candidate.id === text(form, field))
    if (!account) throw new Invalid('Elige una cuenta.')
    return account
  }
}

export const NO_READ: FormState = { status: 'error', message: `${ERROR_MESSAGE.unavailable} No se envió nada.` }

export const createOperation: Handler = async (app, form) => {
  const pick = await accountUnits(app)
  if (!pick) return NO_READ
  const type = text(form, 'type')
  const date = required(form, 'occurredOn', 'la fecha')
  const common = {
    type,
    idempotency: keyOf(form),
    occurredOn: date,
    postedOn: text(form, 'postedOn') || date,
    description: required(form, 'description', 'la descripción'),
  }
  let command: unknown
  if (type === 'own_transfer' || type === 'debt_payment') {
    const from = pick(form, 'fromAccountId')
    const to = pick(form, 'toAccountId')
    if (from.id === to.id) throw new Invalid('Elige dos cuentas distintas.')
    const amountOut = amount(form, 'amountOut', from.unit, 'el importe que sale')
    if (from.unit !== to.unit && !text(form, 'amountIn')) {
      throw new Invalid(`Las cuentas tienen monedas distintas: escribe cuánto llega en ${to.unit}.`)
    }
    command = {
      ...common,
      fromAccountId: from.id,
      toAccountId: to.id,
      amountOut,
      amountIn: text(form, 'amountIn') ? amount(form, 'amountIn', to.unit, 'el importe que llega') : amountOut,
      fee: text(form, 'fee') ? amount(form, 'fee', from.unit, 'la comisión') : null,
      fxQuotes: [
        ...quotes(form, 'rateFrom', from.unit, date),
        ...(to.unit === from.unit ? [] : quotes(form, 'rateTo', to.unit, date)),
      ],
    }
  } else {
    const account = pick(form, 'accountId')
    const value = amount(form, 'amount', account.unit, 'el importe')
    const portion =
      type === 'refund' && text(form, 'portionAmount')
        ? {
            amount: amount(
              form,
              'portionAmount',
              parsed({ safeParse: unitOf }, text(form, 'portionUnit')),
              'la porción devuelta',
            ),
            reference: required(form, 'portionReference', 'el respaldo de la porción devuelta'),
          }
        : null
    command = {
      ...common,
      accountId: account.id,
      amount: value,
      fxQuotes: quotes(form, 'rate', account.unit, date),
      ...(type === 'refund' ? { relatedEntryId: text(form, 'relatedEntryId'), historicalPortion: portion } : {}),
    }
  }
  let operation: RecordOperation = parsed(RecordOperationSchema, command)
  // Con el comprobante, los dos importes del traspaso fijan la tasa real.
  const receipt = text(form, 'receipt')
  if (receipt) {
    const effective = withEffectiveRate(operation, 'CLP', receipt)
    if (!effective.ok) throw new Invalid('El comprobante solo aplica a traspasos entre pesos y otra moneda.')
    operation = effective.value
  }
  const category = text(form, 'category')
  const splits =
    category && 'amount' in operation
      ? [{ categoryId: parsed(CategoryIdSchema, category), amount: operation.amount }]
      : []
  const ports = { reader: app.reader, ledger: app.ledger, review: app.reviews, categories: app.categories }
  const count = installmentCount(form)
  const result =
    count > 1 && operation.type === 'expense'
      ? await recordInstallmentPurchase(
          {
            operation,
            splits,
            count,
            firstClosingOn: await firstClosingFor(app, form, operation.accountId, operation.postedOn),
          },
          { ...ports, cards: app.cards },
        )
      : await recordMovement({ operation, splits }, ports)
  return outcome(result, (value: MovementOutcome & { installments?: Result<unknown> | null }) =>
    value.state === 'needs_review'
      ? {
          status: 'done',
          message: 'Quedó en la cola de revisión: faltan datos para confirmarlo. Todavía no cambia tus saldos.',
          href: '/revision',
          linkLabel: 'Ver la cola de revisión',
        }
      : {
          status: 'done',
          message: [
            value.posted.outcome === 'replayed' ? 'Ya estaba registrado; no se duplicó.' : 'Movimiento registrado.',
            value.classification?.ok === false ? 'La categoría no se guardó: asígnala desde el movimiento.' : '',
            value.installments?.ok === false ? 'Las cuotas no se guardaron: agrégalas desde el movimiento.' : '',
          ]
            .filter(Boolean)
            .join(' '),
          href: `/movimientos/${value.posted.entryId}`,
          linkLabel: 'Ver el movimiento',
        },
  )
}

const unitOf = (value: unknown): { success: true; data: UnitCode } | { success: false } => {
  const unit = UNIT_CODES.find((candidate) => candidate === value)
  return unit ? { success: true, data: unit } : { success: false }
}

export const openAccount: Handler = async (app, form) => {
  const unit = parsed({ safeParse: unitOf }, text(form, 'unit'))
  const openedOn = required(form, 'openedOn', 'la fecha del saldo inicial')
  const balance =
    text(form, 'balanceState') === 'unknown'
      ? null
      : amount(form, 'openingBalance', unit, 'el saldo (0 si no tiene)', true)
  const command = parsed(OpenAccountSchema, {
    idempotency: keyOf(form),
    name: required(form, 'name', 'el nombre'),
    institution: text(form, 'institution') || null,
    productKind: text(form, 'productKind'),
    unit,
    openedOn,
    openingBalance: balance,
    fxQuotes: balance === null ? [] : quotes(form, 'rate', unit, openedOn),
  })
  return outcome(await openAccountCase(command, { reader: app.reader, ledger: app.ledger }), (value) => ({
    status: 'done',
    message: value.outcome === 'replayed' ? 'La cuenta ya existía; no se duplicó.' : 'Cuenta creada.',
    href:
      command.productKind === 'credit_card'
        ? `/tarjetas/${value.accountId}?editar=cupo`
        : `/cuentas/${value.accountId}`,
    linkLabel: command.productKind === 'credit_card' ? 'Configurar cupo total' : 'Ver la cuenta',
  }))
}

export const recordOpening: Handler = async (app, form) => {
  const accounts = await accountUnits(app)
  if (!accounts) return NO_READ
  const account = accounts(form, 'accountId')
  const openedOn = required(form, 'openedOn', 'la fecha de apertura')
  const openingBalance = amount(form, 'openingBalance', account.unit, 'el saldo (0 si no tenía)', true)
  // Un saldo inicial cero no genera asiento, así que no hay nada que revertir.
  if (openingBalance.minor === '0' && text(form, 'confirm') !== 'on') {
    throw new Invalid('Declarar saldo cero no se puede deshacer: marca la confirmación.')
  }
  const command = parsed(RecordOpeningSchema, {
    idempotency: keyOf(form),
    accountId: account.id,
    openingBalance,
    fxQuotes: quotes(form, 'rate', account.unit, openedOn),
  })
  return outcome(await recordOpeningCase(command, { reader: app.reader, ledger: app.ledger }), () => ({
    status: 'done',
    message: 'Saldo inicial registrado.',
  }))
}

export const recordBalanceCut: Handler = async (app, form) => {
  if (text(form, 'confirm') !== 'on')
    throw new Invalid('Marca la confirmación de que el saldo incluye el día del corte.')
  const command = parsed(RecordBalanceCutSchema, {
    idempotency: keyOf(form),
    accountId: text(form, 'accountId'),
    through: required(form, 'through', 'la fecha de corte'),
    balance: amount(form, 'balance', 'CLP', 'el saldo observado', true),
  })
  return outcome(await recordBalanceCutCase(command, { ledger: app.ledger }), () => ({
    status: 'done',
    message: 'Saldo de corte registrado.',
  }))
}

export const deleteIsolatedAccount: Handler = async (app, form) => {
  if (text(form, 'confirm') !== 'on') throw new Invalid('Confirma antes de eliminar la cuenta.')
  const command = parsed(DeleteUnusedAccountRequestSchema, {
    idempotency: keyOf(form),
    accountId: text(form, 'accountId'),
  })
  return outcome(await app.ledger.deleteIsolatedAccount(command), () => ({
    status: 'done',
    message: 'Cuenta eliminada.',
  }))
}

export const closeAccount: Handler = async (app, form) => {
  if (text(form, 'confirm') !== 'on') throw new Invalid('Marca la confirmación antes de cerrar la cuenta.')
  const command = parsed(CloseAccountRequestSchema, {
    idempotency: keyOf(form),
    accountId: text(form, 'accountId'),
    closedOn: required(form, 'closedOn', 'la fecha de cierre'),
  })
  return outcome(await closeAccountCase(command, { ledger: app.ledger }), () => ({
    status: 'done',
    message: 'Cuenta cerrada.',
  }))
}

export const reverseEntry: Handler = async (app, form) => {
  if (text(form, 'confirm') !== 'on') throw new Invalid('Marca la confirmación antes de revertir.')
  const command = parsed(ReverseEntryRequestSchema, {
    idempotency: keyOf(form),
    entryId: text(form, 'entryId'),
    reversedOn: required(form, 'reversedOn', 'la fecha de la reversión'),
    reason: required(form, 'reason', 'el motivo'),
  })
  return outcome(await reverseEntryCase(command, { reader: app.reader, ledger: app.ledger }), (value) => ({
    status: 'done',
    message: 'Movimiento revertido. El original se conserva.',
    href: `/movimientos/${value.entryId}`,
    linkLabel: 'Ver la reversión',
  }))
}

/** Filas `categoryId` y `splitAmount` en paralelo. Sin filas, el movimiento queda sin categoría. */
export const classifyEntry: Handler = async (app, form) => {
  const detail = await app.reader.entryDetail(parsed(ClassifyEntryRequestSchema.shape.entryId, text(form, 'entryId')))
  if (!detail.ok) return NO_READ
  const total = entryOptions(detail.value).classifiable
  if (!total) throw new Invalid('Este movimiento no lleva categoría.')
  const categories = form.getAll('categoryId').map(String)
  const amounts = form.getAll('splitAmount').map((value) => String(value).trim())
  const rows = categories
    .map((categoryId, i) => ({ categoryId, written: amounts[i] ?? '' }))
    .filter((r) => r.categoryId)
  const splits = rows.map((row) => {
    // Una sola categoría sin importe recibe todo el movimiento.
    if (!row.written && rows.length === 1) return { categoryId: row.categoryId, amount: total }
    const value = parseAmount(row.written, total.unit)
    if (!value || !/^[1-9]/.test(value.minor)) throw new Invalid('Escribe el importe de cada parte.')
    return { categoryId: row.categoryId, amount: value }
  })
  const command = parsed(ClassifyEntryRequestSchema, {
    idempotency: keyOf(form),
    entryId: detail.value.entry.id,
    splits,
  })
  return outcome(await classifyEntryCase(command, app), () => ({ status: 'done', message: 'Categoría guardada.' }))
}

export const classifyStatementExpense: Handler = async (app, form) => {
  if (!app.ledger.classifyStatementExpense) return NO_READ
  const version = text(form, 'version')
  const command = parsed(ClassifyStatementExpenseSchema, {
    statementId: text(form, 'statementId'),
    categoryId: text(form, 'categoryId') || null,
    version: /^\d{1,10}$/.test(version) ? Number(version) : null,
  })
  return outcome(await app.ledger.classifyStatementExpense(command), () => ({
    status: 'done',
    message: 'Categoría guardada.',
  }))
}

export const createCategory: Handler = async (app, form) => {
  const command = parsed(CreateCategoryRequestSchema, {
    name: required(form, 'name', 'el nombre'),
    parentId: text(form, 'parentId') || null,
  })
  return outcome(await app.categories.create(command), () => ({ status: 'done', message: 'Categoría creada.' }))
}

export const renameCategory: Handler = async (app, form) => {
  const command = parsed(RenameCategoryRequestSchema, {
    categoryId: text(form, 'categoryId'),
    name: required(form, 'name', 'el nombre'),
  })
  return outcome(await app.categories.rename(command), () => ({ status: 'done', message: 'Nombre guardado.' }))
}

export const archiveCategory: Handler = async (app, form) => {
  const command = parsed(ArchiveCategoryRequestSchema, {
    categoryId: text(form, 'categoryId'),
    archived: text(form, 'archived') === 'true',
  })
  return outcome(await app.categories.archive(command), (category) => ({
    status: 'done',
    message: category.archived ? 'Categoría archivada.' : 'Categoría reactivada.',
  }))
}

export const dismissReview: Handler = async (app, form) => {
  const reviewId = required(form, 'reviewId', 'la revisión')
  const result = await app.reviews.resolve({ action: 'dismiss', reviewId, note: text(form, 'note') || null })
  return outcome(result, () => ({ status: 'done', message: 'Descartado. No cambió tus saldos.' }))
}

/** Con una tasa aportada se confirma la misma operación, completada; la clave original no cambia. */
export const confirmReview: Handler = async (app, form) => {
  const reviewId = required(form, 'reviewId', 'la revisión')
  let operation: RecordOperation | undefined
  if (text(form, 'rate')) {
    const review = await app.reviews.get(reviewId)
    if (!review.ok) return NO_READ
    const pending = review.value.operation
    const amounts = 'amountOut' in pending ? [pending.amountOut, pending.amountIn] : [pending.amount]
    const unit = amounts.find((value) => value.unit !== 'CLP')?.unit ?? 'CLP'
    operation = { ...pending, fxQuotes: [...pending.fxQuotes, ...quotes(form, 'rate', unit, pending.occurredOn)] }
  }
  const result = await confirmReviewCase(operation ? { reviewId, operation } : { reviewId }, {
    reader: app.reader,
    reviews: app.reviews,
  })
  return outcome(result, (value) => ({
    status: 'done',
    message: 'Operación confirmada.',
    href: `/movimientos/${value.entryId}`,
    linkLabel: 'Ver el movimiento',
  }))
}

export function installmentCount(form: FormData) {
  const written = text(form, 'installments')
  if (!written) return 1
  if (!/^([1-9]|[1-5]\d|60)$/.test(written)) throw new Invalid('Las cuotas van de 1 a 60.')
  return Number(written)
}

/** El primer cierre que escriba la persona o, si lo deja vacío, el que propone el motor según la tarjeta. */
export async function firstClosingFor(app: SaldoSession, form: FormData, accountId: string, postedOn: string) {
  const written = text(form, 'firstClosingOn')
  if (written) return written
  const cards = await readCards(null, { cards: app.cards })
  const card = cards.ok ? cards.value.find((candidate) => candidate.accountId === accountId) : undefined
  if (cards.ok && !card) throw new Invalid('Las cuotas solo se usan con tarjetas de crédito.')
  const proposed = card ? firstClosing(postedOn, card) : null
  if (!proposed) throw new Invalid('Indica el primer cierre: no se conoce el día de cierre de la tarjeta.')
  return proposed
}

/** Vacío es un dato desconocido, no un cero. */
const day = (form: FormData, field: string) => {
  const written = text(form, field)
  if (!written) return null
  if (!/^([1-9]|[12]\d|3[01])$/.test(written)) throw new Invalid('Los días van del 1 al 31.')
  return Number(written)
}

async function cardUnit(app: SaldoSession, form: FormData) {
  const accounts = await accountUnits(app)
  return accounts ? accounts(form, 'accountId') : null
}

const optionalAmount = (form: FormData, field: string, unit: UnitCode, label: string) => {
  const written = text(form, field)
  if (!written) return null
  const value = parseAmount(written, unit)
  if (!value || value.minor.startsWith('-')) throw new Invalid(`Revisa ${label}.`)
  return value
}

export const setCardTerms: Handler = async (app, form) => {
  const card = await cardUnit(app, form)
  if (!card) return NO_READ
  const command = parsed(SetCardTermsRequestSchema, {
    idempotency: keyOf(form),
    accountId: card.id,
    effectiveFrom: required(form, 'effectiveFrom', 'desde cuándo rige'),
    creditLimit: optionalAmount(form, 'creditLimit', card.unit, 'el cupo'),
    closingDay: day(form, 'closingDay'),
    dueDay: day(form, 'dueDay'),
  })
  return outcome(await setCardTermsCase(command, { cards: app.cards }), () => ({
    status: 'done',
    message: 'Condiciones guardadas.',
  }))
}

export const recordStatement: Handler = async (app, form) => {
  const card = await cardUnit(app, form)
  if (!card) return NO_READ
  const command = parsed(RecordStatementRequestSchema, {
    idempotency: keyOf(form),
    accountId: card.id,
    closingOn: required(form, 'closingOn', 'la fecha de cierre'),
    dueOn: required(form, 'dueOn', 'la fecha de vencimiento'),
    total:
      optionalAmount(form, 'total', card.unit, 'el total facturado') ?? amount(form, 'total', card.unit, 'el total'),
    minimum: optionalAmount(form, 'minimum', card.unit, 'el pago mínimo'),
  })
  return outcome(await recordStatementCase(command, { cards: app.cards }), () => ({
    status: 'done',
    message: 'Estado de cuenta guardado. No crea compras ni cambia tu deuda.',
  }))
}

export const setInstallmentPlan: Handler = async (app, form) => {
  const command = parsed(SetInstallmentPlanRequestSchema, {
    idempotency: keyOf(form),
    entryId: text(form, 'entryId'),
    count: installmentCount(form),
    interest: 'none',
    firstClosingOn: required(form, 'firstClosingOn', 'el primer cierre'),
  })
  return outcome(await setInstallmentPlanCase(command, { cards: app.cards }), () => ({
    status: 'done',
    message: 'Cuotas guardadas.',
  }))
}

const NO_PLANNING: FormState = { status: 'error', message: 'La planificación todavía no está disponible.' }

const chosenUnit = (form: FormData): UnitCode => UNIT_CODES.find((code) => code === text(form, 'unit')) ?? 'CLP'

/** `cubre` llega como `recurrence:<id>` o `debt:<id>`. */
function coversOf(value: string) {
  if (!value) return null
  const [kind, id] = value.split(':')
  return kind === 'recurrence' ? { kind, recurrenceId: id } : { kind, accountId: id }
}

export const saveGoal: Handler = async (app, form) => {
  const planning = planningOf(app)
  if (!planning) return NO_PLANNING
  const unit = chosenUnit(form)
  const command = parsed(SaveGoalRequestSchema, {
    idempotency: keyOf(form),
    goalId: text(form, 'goalId') || null,
    name: required(form, 'name', 'el nombre'),
    target: text(form, 'target') ? amount(form, 'target', unit, 'el objetivo') : null,
    targetOn: text(form, 'targetOn') || null,
    covers: coversOf(text(form, 'covers')),
  })
  return outcome(await saveGoalCase(command, { planning }), () => ({ status: 'done', message: 'Meta guardada.' }))
}

const GOAL_DONE = {
  completed: 'Meta completada. Lo apartado vuelve a estar libre.',
  cancelled: 'Meta cancelada. Lo apartado vuelve a estar libre.',
  active: 'Meta reactivada, sin reservas.',
}

export const setGoalStatus: Handler = async (app, form) => {
  const planning = planningOf(app)
  if (!planning) return NO_PLANNING
  const next = text(form, 'status')
  // Cerrar libera reservas: se pide confirmación explícita.
  if (next !== 'active' && text(form, 'confirm') !== 'on') throw new Invalid('Marca la confirmación.')
  const command = parsed(SetGoalStatusRequestSchema, {
    idempotency: keyOf(form),
    goalId: text(form, 'goalId'),
    status: next,
  })
  return outcome(await setGoalStatusCase(command, { planning }), () => ({
    status: 'done',
    message: GOAL_DONE[command.status],
  }))
}

export const answerClosingPayment: Handler = async (app, form) => {
  const answer = text(form, 'answer')
  if (!answer) throw new Invalid('Elige una respuesta.')
  const command = parsed(AnswerClosingPaymentRequestSchema, {
    idempotency: keyOf(form),
    entryId: text(form, 'entryId'),
    answer,
  })
  return outcome(await answerClosingPaymentCase(command, { cards: app.cards }), () => ({
    status: 'done',
    message: 'Respuesta guardada.',
  }))
}

export const setReserve: Handler = async (app, form) => {
  const planning = planningOf(app)
  if (!planning) return NO_PLANNING
  const pick = await accountUnits(app)
  if (!pick) return NO_READ
  const account = pick(form, 'accountId')
  const total = parseAmount(required(form, 'amount', 'el total apartado'), account.unit)
  if (!total || total.minor.startsWith('-')) throw new Invalid('Escribe el total apartado, o 0 para liberarlo.')
  const command = parsed(SetReserveRequestSchema, {
    idempotency: keyOf(form),
    goalId: text(form, 'goalId'),
    accountId: account.id,
    amount: total,
  })
  return outcome(await setReserveCase(command, { planning }), () => ({
    status: 'done',
    message: total.minor === '0' ? 'Dinero liberado.' : 'Reserva guardada. El dinero sigue en tu cuenta.',
  }))
}

/** El día pactado se conserva cuando un mes corto lo adelanta: un 31 no pasa a ser 28 por editarlo en febrero. */
function agreedDay(startsOn: string, previous: number) {
  const day = Number(startsOn.slice(8))
  const endOfMonth = addDays(startsOn, 1).endsWith('-01')
  return endOfMonth && previous > day ? previous : day
}

function frequencyOf(form: FormData, startsOn: string) {
  const [period, every] = required(form, 'frequency', 'la frecuencia').split(':')
  if (period === 'week') return { period, every: Number(every) }
  return { period, every: Number(every), day: agreedDay(startsOn, Number(text(form, 'day'))) }
}

export const saveRecurrence: Handler = async (app, form) => {
  const planning = planningOf(app)
  if (!planning) return NO_PLANNING
  const startsOn = required(form, 'startsOn', 'la fecha')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startsOn)) throw new Invalid('Elige una fecha válida.')
  const unit = chosenUnit(form)
  const value = text(form, 'amount') ? amount(form, 'amount', unit, 'el importe') : null
  const variable = text(form, 'variable') === 'on'
  if (!variable && !value) throw new Invalid('Escribe el importe, o marca que varía.')
  const command = parsed(SaveRecurrenceRequestSchema, {
    idempotency: keyOf(form),
    recurrenceId: text(form, 'recurrenceId') || null,
    kind: text(form, 'kind'),
    description: required(form, 'description', 'la descripción'),
    accountId: required(form, 'accountId', 'la cuenta'),
    categoryId: text(form, 'categoryId') || null,
    unit,
    expected: variable ? { kind: 'variable', estimate: value } : { kind: 'fixed', amount: value },
    frequency: frequencyOf(form, startsOn),
    toleranceDays: Number(text(form, 'toleranceDays') || '3'),
    startsOn,
  })
  return outcome(await saveRecurrenceCase(command, { planning }), () => ({
    status: 'done',
    message: 'Guardado. No registra ningún movimiento.',
  }))
}

export const endRecurrence: Handler = async (app, form) => {
  const planning = planningOf(app)
  if (!planning) return NO_PLANNING
  const command = parsed(EndRecurrenceRequestSchema, {
    idempotency: keyOf(form),
    recurrenceId: text(form, 'recurrenceId'),
    endsOn: text(form, 'resume') === 'true' ? null : required(form, 'endsOn', 'el último día'),
  })
  return outcome(await endRecurrenceCase(command, { planning }), () => ({
    status: 'done',
    message: command.endsOn ? 'Terminada. Lo anterior se conserva.' : 'Reactivada.',
  }))
}

export const resolveOccurrence: Handler = async (app, form) => {
  const planning = planningOf(app)
  if (!planning) return NO_PLANNING
  const state = text(form, 'state')
  const command = parsed(ResolveOccurrenceRequestSchema, {
    idempotency: keyOf(form),
    recurrenceId: text(form, 'recurrenceId'),
    expectedOn: text(form, 'expectedOn'),
    resolution:
      state === 'settled'
        ? { state, entryId: required(form, 'entryId', 'el movimiento') }
        : state === 'confirmed'
          ? {
              state,
              date: required(form, 'date', 'la fecha'),
              amount: amount(form, 'amount', chosenUnit(form), 'el importe'),
            }
          : state === 'skipped'
            ? { state, note: text(form, 'note') || null }
            : { state },
  })
  const messages = {
    confirmed: 'Confirmado. Todavía no se registra como pagado.',
    settled: 'Movimiento vinculado.',
    skipped: 'Omitida.',
    pending: 'Quedó pendiente.',
  }
  return outcome(await resolveOccurrenceCase(command, { planning }), () => ({
    status: 'done',
    message: messages[command.resolution.state],
  }))
}

/** Una cuota por línea: `número;fecha;total` y, si el documento lo trae, `capital;interés;comisión;seguro`. */
function installmentsOfText(written: string, unit: UnitCode) {
  const lines = written
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return lines.map((line, index) => {
    const bad = () => new Invalid(`Revisa la línea ${index + 1} del calendario.`)
    const [number, dueOn, total, ...parts] = line.split(';').map((part) => part.trim())
    if (!number || !dueOn || !total || (parts.length !== 0 && parts.length !== 4)) throw bad()
    const read = (value: string) => {
      const parsedAmount = parseAmount(value, unit)
      if (!parsedAmount) throw bad()
      return parsedAmount
    }
    const [principal, interest, fees, insurance] = parts.map(read)
    return {
      number: Number(number),
      dueOn,
      total: read(total),
      breakdown: parts.length === 0 ? null : { principal, interest, fees, insurance },
    }
  })
}

export const setLoanSchedule: Handler = async (app, form) => {
  const planning = planningOf(app)
  if (!planning) return NO_PLANNING
  const pick = await accountUnits(app)
  if (!pick) return NO_READ
  const account = pick(form, 'accountId')
  const command = parsed(SetLoanScheduleRequestSchema, {
    idempotency: keyOf(form),
    accountId: account.id,
    asOf: required(form, 'asOf', 'la fecha del documento'),
    source: 'manual',
    installments: installmentsOfText(required(form, 'installments', 'las cuotas'), account.unit),
  })
  return outcome(await setLoanScheduleCase(command, { planning }), () => ({
    status: 'done',
    message: 'Calendario guardado. No cambió tu deuda.',
  }))
}

export const settleLoanInstallment: Handler = async (app, form) => {
  const planning = planningOf(app)
  if (!planning) return NO_PLANNING
  const entryId = text(form, 'entryId')
  if (!entryId && text(form, 'undo') !== 'true') throw new Invalid('Elige el pago.')
  const command = parsed(SettleLoanInstallmentRequestSchema, {
    idempotency: keyOf(form),
    accountId: required(form, 'accountId', 'el crédito'),
    number: Number(text(form, 'number')),
    entryIds: entryId ? [entryId] : [],
  })
  const settled = await settleLoanInstallmentCase(command, { planning })
  if (!settled.ok && settled.error.code === 'already_resolved') {
    return {
      status: 'error',
      message: 'Esa cuota ya está pagada con otro movimiento. Para cambiarlo, déjala pendiente primero.',
    }
  }
  return outcome(settled, () => ({
    status: 'done',
    message: entryId ? 'Cuota marcada como pagada.' : 'La cuota quedó pendiente.',
  }))
}

export const payLoanInstallment: Handler = async (app, form) => {
  const planning = planningOf(app)
  if (!planning) return NO_PLANNING
  const pick = await accountUnits(app)
  if (!pick) return NO_READ
  const loan = pick(form, 'accountId')
  const from = pick(form, 'fromAccountId')
  const date = required(form, 'occurredOn', 'la fecha')
  const ports = {
    reader: app.reader,
    ledger: app.ledger,
    review: app.reviews,
    categories: app.categories,
    planning,
  }
  const result = await payLoanInstallmentCase(
    {
      idempotency: keyOf(form),
      accountId: loan.id,
      number: Number(text(form, 'number')),
      fromAccountId: from.id,
      paid: amount(form, 'paid', from.unit, 'lo que salió'),
      fee: text(form, 'fee') ? amount(form, 'fee', from.unit, 'la comisión') : null,
      breakdown: null,
      occurredOn: date,
      postedOn: date,
      description: `Cuota ${text(form, 'number')}`,
    },
    ports,
  )
  if (!result.ok && result.error.code === 'already_resolved') {
    return { status: 'error', message: 'Esa cuota ya estaba pagada. No se registró un segundo pago.' }
  }
  if (result.ok && result.value.state === 'posted') {
    const { settlement, posted } = result.value
    // El pago se escribió, pero otro movimiento ya había pagado la cuota: la persona decide cuál sobra.
    if (settlement && !settlement.ok && settlement.error.code === 'already_resolved') {
      return {
        status: 'error',
        message: 'La cuota ya estaba pagada y este pago también quedó registrado. Revísalo y reviértelo si sobra.',
        href: `/movimientos/${posted.entryId}`,
        linkLabel: 'Ver el segundo pago',
      }
    }
  }
  return outcome(result, (value) => {
    if (value.state === 'needs_review') {
      return {
        status: 'done',
        message: 'Quedó por revisar: la cuota sigue pendiente.',
        href: '/revision',
        linkLabel: 'Ver la revisión',
      }
    }
    return {
      status: 'done',
      message:
        value.settlement && !value.settlement.ok
          ? 'El pago quedó registrado, pero no se vinculó con la cuota. Vincúlalo desde aquí.'
          : 'Pago registrado y cuota marcada como pagada.',
    }
  })
}
