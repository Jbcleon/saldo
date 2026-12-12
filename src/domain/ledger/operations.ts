import type {
  AccountId,
  AccountRef,
  FxQuote,
  JournalDraft,
  Money,
  OpenAccount,
  OpenAccountRequest,
  OperationBasis,
  Posting,
  PostingBasis,
  RecordOperation,
  Result,
  SystemAccountRole,
  UnitCode,
} from '@/contracts'
import { PRODUCT_CLASS } from '@/contracts'
import { attempt, Fault } from '../fault'
import { convert, effectiveQuote, minorOf, moneyOf } from '../money/money'
import { divideRounded } from '../money/rounding'
import { movementOf } from './classification'
import { type AccountState, accountStateOf, addPosting, carryingValue } from './position'
import { assertDraft, isCostAdjustment } from './validate'

export type OperationContext = {
  readonly bookUnit: UnitCode
  readonly accounts: ReadonlyMap<AccountId, AccountState>
  /** Solo para devoluciones: el gasto original y lo que ya se devolvió de él. */
  readonly refundOf: OperationBasis['refundOf']
}

/** Adapta la lectura de la base a los tipos del motor. */
export const operationContext = ({ bookUnit, accounts, refundOf }: OperationBasis): OperationContext => ({
  bookUnit,
  accounts: new Map(accounts.map((account) => [account.accountId, accountStateOf(account)])),
  refundOf,
})

export type BuiltOperation = {
  readonly draft: JournalDraft
  /** Versiones leídas para el cálculo; la base rechaza el asiento si alguna cambió. */
  readonly basis: PostingBasis
  /** Cuentas cuyo costo se desconoce: el asiento es válido, pero su diferencia de cambio realizada no se midió. */
  readonly unmeasuredFx: readonly AccountId[]
}

/** Cotización única hacia la unidad de contabilización. No se invierten tasas ni se elige entre dos. */
function findQuote(quotes: readonly FxQuote[], base: UnitCode, quote: UnitCode): FxQuote | undefined {
  const [found, ...others] = quotes.filter((fx) => fx.base === base && fx.quote === quote)
  if (others.length > 0) throw new Fault('invalid_input', `duplicated_quote ${base}/${quote}`)
  return found
}

function requireQuote(quotes: readonly FxQuote[], base: UnitCode, quote: UnitCode): FxQuote {
  const found = findQuote(quotes, base, quote)
  if (found === undefined) throw new Fault('fx_quote_missing', `${base}/${quote}`)
  return found
}

/** Acumula las partidas de una operación y separa las diferencias de cambio realizadas. */
class EntryBuilder {
  private readonly accounts: Map<AccountId, AccountState>
  private readonly movements: Posting[] = []
  private readonly adjustments: Posting[] = []
  private readonly differences: Posting[] = []
  private readonly unmeasured = new Set<AccountId>()
  private readonly moved = new Set<AccountId>()

  constructor(
    private readonly context: OperationContext,
    private readonly operation: RecordOperation,
  ) {
    this.accounts = new Map(context.accounts)
  }

  account(id: AccountId): AccountState {
    const account = this.accounts.get(id)
    if (account === undefined) throw new Fault('not_found')
    if (account.status === 'closed') throw new Fault('account_closed')
    return account
  }

  book(minor: bigint): Money {
    return moneyOf(this.context.bookUnit, minor)
  }

  quoteFor(unit: UnitCode): FxQuote {
    return requireQuote(this.operation.fxQuotes, unit, this.context.bookUnit)
  }

  /**
   * Mueve `minor` en la cuenta y devuelve su valor contable a la tasa usada, sin el ajuste de costo. Con
   * `carryover`, `fx` ya expresa el costo histórico que se traslada y la salida no realiza ninguna diferencia.
   */
  move(id: AccountId, minor: bigint, fx?: FxQuote, carryover = false): bigint {
    const state = this.account(id)
    this.moved.add(id)
    const amount = moneyOf(state.unit, minor)
    if (state.unit === this.context.bookUnit) {
      this.push(id, { account: { kind: 'account', id }, amount, bookAmount: amount, fx: null })
      return minor
    }
    const quote = fx ?? this.quoteFor(state.unit)
    const value = (quantity: bigint) => minorOf(convert(moneyOf(state.unit, quantity), quote))
    const bookAmount = value(minor)
    this.push(id, { account: { kind: 'account', id }, amount, bookAmount: this.book(bookAmount), fx: quote })

    if (state.position === null) {
      // Sale de un activo o reduce una deuda: habría una diferencia realizada que no se puede medir.
      if (minor < 0n === (state.class === 'asset')) this.unmeasured.add(id)
      return bookAmount
    }
    const adjustment = carryover ? 0n : carryingValue(state.position, minor, value) - bookAmount
    if (adjustment !== 0n) {
      const account: AccountRef = { kind: 'account', id }
      this.push(id, { account, amount: moneyOf(state.unit, 0n), bookAmount: this.book(adjustment), fx: null })
      this.difference(-adjustment)
    }
    return bookAmount
  }

  system(role: SystemAccountRole, minor: bigint) {
    this.movements.push(this.nominal(role, minor))
  }

  /** Débito: pérdida. Crédito: ganancia. */
  difference(minor: bigint) {
    if (minor !== 0n) this.differences.push(this.nominal(minor > 0n ? 'fx_loss' : 'fx_gain', minor))
  }

  build(relatedEntryId: JournalDraft['relatedEntryId'] = null): BuiltOperation {
    const { type, occurredOn, postedOn, description } = this.operation
    const draft: JournalDraft = {
      kind: type,
      occurredOn,
      postedOn,
      description,
      bookUnit: this.context.bookUnit,
      postings: [...this.movements, ...this.adjustments, ...this.differences],
      relatedEntryId,
    }
    const unitOf = (ref: AccountRef) => (ref.kind === 'account' ? this.accounts.get(ref.id)?.unit : undefined)
    const positions = [...this.moved]
      .map((accountId) => ({ accountId, state: this.account(accountId) }))
      .filter(({ state }) => state.unit !== this.context.bookUnit)
      .map(({ accountId, state }) => ({ accountId, version: state.version }))
    const refunded = type === 'refund' ? (this.context.refundOf?.refunded ?? null) : null
    return {
      draft: assertDraft(draft, unitOf),
      basis: { positions, refunded },
      unmeasuredFx: [...this.unmeasured],
    }
  }

  private nominal(role: SystemAccountRole, minor: bigint): Posting {
    const amount = this.book(minor)
    return { account: { kind: 'system', role }, amount, bookAmount: amount, fx: null }
  }

  private push(id: AccountId, posting: Posting) {
    const list = isCostAdjustment(posting, this.context.bookUnit) ? this.adjustments : this.movements
    list.push(posting)
    const state = this.account(id)
    if (state.position !== null) this.accounts.set(id, { ...state, position: addPosting(state.position, posting) })
  }
}

type Transfer = Extract<RecordOperation, { type: 'own_transfer' | 'debt_payment' }>

/**
 * Tasa con la que una transferencia propia en la misma moneda traslada el costo histórico, sin diferencia realizada.
 * Solo necesita una cotización si el saldo no alcanza o si su costo es desconocido.
 */
function carryoverQuote(state: AccountState, amount: Money, operation: Transfer, bookUnit: UnitCode): FxQuote {
  const quoted = findQuote(operation.fxQuotes, amount.unit, bookUnit)
  const required = () => quoted ?? requireQuote(operation.fxQuotes, amount.unit, bookUnit)
  if (state.position === null) return required()
  const value = (quantity: bigint) => minorOf(convert(moneyOf(amount.unit, quantity), required()))
  const cost = -carryingValue(state.position, -minorOf(amount), value)
  if (quoted !== undefined && minorOf(convert(amount, quoted)) === cost) return quoted
  return effectiveQuote(amount, moneyOf(bookUnit, cost), operation.occurredOn, 'Costo promedio ponderado')
}

function recordTransfer(entry: EntryBuilder, operation: Transfer, bookUnit: UnitCode): BuiltOperation {
  const { type, fromAccountId, toAccountId, amountOut, amountIn, fee } = operation
  const from = entry.account(fromAccountId)
  const to = entry.account(toAccountId)
  if (fromAccountId === toAccountId) throw new Fault('invalid_input', 'same_account')
  if (from.class !== 'asset' || to.class !== (type === 'own_transfer' ? 'asset' : 'liability')) {
    throw new Fault('invalid_input', `${type}: ${from.class} → ${to.class}`)
  }
  if (amountOut.unit !== from.unit || amountIn.unit !== to.unit || (fee !== null && fee.unit !== from.unit)) {
    throw new Fault('unit_mismatch')
  }
  const out = minorOf(amountOut)
  const charge = fee === null ? 0n : minorOf(fee)
  // En la misma unidad, lo que no llega al destino es una comisión y debe declararse.
  if (from.unit === to.unit && out !== minorOf(amountIn)) throw new Fault('unbalanced', 'transfer_amounts')

  if (type === 'own_transfer' && from.unit === to.unit && from.unit !== bookUnit) {
    const fx = carryoverQuote(from, amountOut, operation, bookUnit)
    entry.move(fromAccountId, -out, fx, true)
    // Si el destino estaba sobregirado, lo recibido paga ese saldo y eso sí realiza su diferencia.
    entry.move(toAccountId, out, fx)
    // La comisión sí usa el saldo: se valoriza a la tasa de la operación.
    if (charge > 0n) entry.system('fees', -entry.move(fromAccountId, -charge))
    return entry.build()
  }

  // La comisión absorbe el redondeo conjunto, para que no aparezca como diferencia de cambio.
  const total = -entry.move(fromAccountId, -(out + charge))
  const sent = from.unit === bookUnit ? out : minorOf(convert(amountOut, entry.quoteFor(from.unit)))
  const received = entry.move(toAccountId, minorOf(amountIn))
  if (charge > 0n) entry.system('fees', total - sent)
  entry.difference(sent - received)
  return entry.build()
}

type Refund = Extract<RecordOperation, { type: 'refund' }>

/**
 * Reduce el gasto original por su valor histórico; la variación de la tasa desde la compra es una diferencia de cambio.
 * Cada devolución lleva lo descontado hasta la proporción que corresponde al total devuelto, y no una cuota aislada: así
 * las parciales suman exactamente el gasto, aunque alguna anterior se haya revertido.
 */
function recordRefund(entry: EntryBuilder, operation: Refund, { refundOf, bookUnit }: OperationContext) {
  if (refundOf === null || refundOf.entry.id !== operation.relatedEntryId) throw new Fault('not_found')
  const { entry: original, refunded } = refundOf
  if (original.kind !== 'expense' || original.reversedBy !== null || original.bookUnit !== bookUnit) {
    throw new Fault('invalid_input', 'refund_of')
  }
  const movement = movementOf(original)
  if (
    refunded.amount.unit !== movement.amount.unit ||
    [refunded.book, refunded.otherBook].some((m) => m.unit !== bookUnit)
  ) {
    throw new Fault('unit_mismatch', 'refunded')
  }
  const spent = minorOf(movement.amount)
  const expense = minorOf(movement.ordinary)
  const amount = minorOf(operation.amount)
  const credited = minorOf(refunded.book)
  const received = entry.move(operation.accountId, amount)

  // En otra unidad no se sabe qué proporción se devolvió: reduce el gasto en lo recibido.
  let credit = received
  if (operation.amount.unit === movement.amount.unit) {
    const returned = minorOf(refunded.amount) + amount
    if (returned > spent) throw new Fault('invalid_input', 'refund_exceeds_expense')
    const due = divideRounded(expense * returned, spent) - credited
    credit = due > 0n ? due : 0n
  }
  if (credited + minorOf(refunded.otherBook) + credit > expense) {
    throw new Fault('invalid_input', 'refund_exceeds_expense')
  }
  entry.system('expense', -credit)
  entry.difference(credit - received)
  return entry.build(operation.relatedEntryId)
}

/** Traduce la intención del usuario en un asiento balanceado. No escribe ni consulta nada. */
export const buildOperation = (operation: RecordOperation, context: OperationContext): Result<BuiltOperation> =>
  attempt(() => {
    const entry = new EntryBuilder(context, operation)
    if ('amountOut' in operation) return recordTransfer(entry, operation, context.bookUnit)
    if (operation.amount.unit !== entry.account(operation.accountId).unit) throw new Fault('unit_mismatch')
    if (operation.type === 'refund') return recordRefund(entry, operation, context)

    const amount = minorOf(operation.amount)
    const value = entry.move(operation.accountId, operation.type === 'expense' ? -amount : amount)
    entry.system(operation.type, -value)
    return entry.build()
  })

/** Prepara la apertura de una cuenta. Un saldo desconocido no genera asiento y queda marcado; cero tampoco lo genera. */
export const buildOpening = (command: OpenAccount, bookUnit: UnitCode): Result<OpenAccountRequest> =>
  attempt(() => {
    const { idempotency, name, institution, productKind, unit, openedOn, openingBalance, fxQuotes } = command
    const request = { idempotency, account: { name, institution, productKind, unit, openedOn } }
    if (openingBalance === null) return { ...request, opening: null, openingKnown: false }
    if (openingBalance.unit !== unit) throw new Fault('unit_mismatch')
    const natural = minorOf(openingBalance)
    if (natural === 0n) return { ...request, opening: null, openingKnown: true }

    const amount = moneyOf(unit, PRODUCT_CLASS[productKind] === 'asset' ? natural : -natural)
    const fx = unit === bookUnit ? null : requireQuote(fxQuotes, unit, bookUnit)
    const bookAmount = fx === null ? amount : convert(amount, fx)
    const equity = moneyOf(bookUnit, -minorOf(bookAmount))
    const opening: JournalDraft = {
      kind: 'opening',
      occurredOn: openedOn,
      postedOn: openedOn,
      description: 'Saldo inicial',
      bookUnit,
      postings: [
        { account: { kind: 'opening' }, amount, bookAmount, fx },
        { account: { kind: 'system', role: 'opening_balance' }, amount: equity, bookAmount: equity, fx: null },
      ],
      relatedEntryId: null,
    }
    return { ...request, opening: assertDraft(opening, () => unit), openingKnown: true }
  })
