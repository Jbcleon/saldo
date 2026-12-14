import type {
  AccountId,
  AccountRef,
  FxQuote,
  JournalDraft,
  Money,
  OpenAccount,
  OpenAccountRequest,
  OperationBasis,
  OperationDraft,
  Posting,
  PostingBasis,
  RecordOperation,
  Result,
  SystemAccountRole,
  UnitCode,
} from '@/contracts'
import {
  OpenAccountSchema,
  OperationDetailsSchema,
  OperationDraftSchema,
  PRODUCT_CLASS,
  RecordOperationSchema,
} from '@/contracts'
import { attempt, Fault } from '../fault'
import { convert, isNearest, minorOf, moneyOf, split } from '../money/money'
import { assertOfficialQuote, preferredQuote, quoteApplicability } from '../money/quotes'
import { divideRounded } from '../money/rounding'
import { movementOf } from './classification'
import { type AccountState, accountStateOf, addPosting, assertPosition, carryingValue, EMPTY } from './position'
import { assertDraft, isCostAdjustment } from './validate'

export type OperationContext = {
  readonly bookUnit: UnitCode
  readonly accounts: ReadonlyMap<AccountId, AccountState>
  /** Solo para devoluciones: el gasto original y lo que ya se devolvió de él. */
  readonly refundOf: OperationBasis['refundOf']
  readonly officialQuotes?: readonly FxQuote[]
}

/** Adapta la lectura de la base a los tipos del motor. */
export const operationContext = ({
  bookUnit,
  accounts,
  refundOf,
  officialQuotes,
}: OperationBasis): OperationContext => ({
  bookUnit,
  accounts: new Map(accounts.map((account) => [account.accountId, accountStateOf(account)])),
  refundOf,
  officialQuotes: officialQuotes ?? [],
})

export type BuiltOperation = {
  readonly draft: OperationDraft
  /** Versiones leídas para el cálculo; la base rechaza el asiento si alguna cambió. */
  readonly basis: PostingBasis
  /** Cuentas cuyo costo se desconoce: el asiento es válido, pero su diferencia de cambio realizada no se midió. */
  readonly unmeasuredFx: readonly AccountId[]
  readonly unmeasuredUf: readonly AccountId[]
}

function requireQuote(
  quotes: readonly FxQuote[],
  base: UnitCode,
  quote: UnitCode,
  on: string,
  official: readonly FxQuote[] = [],
): FxQuote {
  const found = preferredQuote(quotes, base, quote)
  if (found === undefined) throw new Fault('review_required', `fx_missing ${base}/${quote}`)
  quoteApplicability(found, on)
  assertOfficialQuote(found, official)
  return found
}

/** Acumula las partidas de una operación y separa las diferencias de cambio realizadas. */
class EntryBuilder {
  private readonly accounts: Map<AccountId, AccountState>
  private readonly movements: Posting[] = []
  private readonly adjustments: Posting[] = []
  private readonly differences: Posting[] = []
  private readonly unmeasured = new Set<AccountId>()
  private readonly unmeasuredUf = new Set<AccountId>()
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
    if (account.position === null && account.recorded === undefined)
      throw new Fault('review_required', 'recorded_position_missing')
    return account
  }

  book(minor: bigint): Money {
    return moneyOf(this.context.bookUnit, minor)
  }

  quoteFor(unit: UnitCode): FxQuote {
    return requireQuote(
      this.operation.fxQuotes,
      unit,
      this.context.bookUnit,
      this.operation.occurredOn,
      this.context.officialQuotes,
    )
  }

  markUnknown(id: AccountId) {
    const state = this.account(id)
    const affected = state.unit === 'CLF' ? this.unmeasuredUf : this.unmeasured
    affected.add(id)
  }

  /**
   * Mueve `minor` y devuelve su valor a la tasa de la operación, separando el ajuste al costo histórico.
   */
  move(id: AccountId, minor: bigint): bigint {
    const state = this.account(id)
    this.moved.add(id)
    const amount = moneyOf(state.unit, minor)
    if (state.unit === this.context.bookUnit) {
      this.push(id, { account: { kind: 'account', id }, amount, bookAmount: amount, fx: null })
      return minor
    }
    const quote = this.quoteFor(state.unit)
    const value = (quantity: bigint) => minorOf(convert(moneyOf(state.unit, quantity), quote))
    const bookAmount = value(minor)
    this.push(id, { account: { kind: 'account', id }, amount, bookAmount: this.book(bookAmount), fx: quote })

    if (state.position === null) {
      // El signo de una apertura desconocida no se deduce de la clase de cuenta.
      this.markUnknown(id)
      return bookAmount
    }
    const adjustment = carryingValue(state.position, minor, value) - bookAmount
    if (adjustment !== 0n) {
      const account: AccountRef = { kind: 'account', id }
      this.push(id, { account, amount: moneyOf(state.unit, 0n), bookAmount: this.book(adjustment), fx: null })
      this.difference(-adjustment, state.unit === 'CLF')
    }
    return bookAmount
  }

  /** Una transferencia de costo se expresa como cantidades exactas; no fabrica una cotización. */
  carry(id: AccountId, quantity: bigint, cost: bigint, incomingTotal?: bigint): void {
    const state = this.account(id)
    this.moved.add(id)
    this.push(id, {
      account: { kind: 'account', id },
      amount: moneyOf(state.unit, quantity),
      bookAmount: this.book(cost),
      fx: null,
      valuation: 'carryover',
    })
    if (state.position === null) {
      this.markUnknown(id)
      return
    }
    if (incomingTotal !== undefined) {
      const value = (opened: bigint) => divideRounded(cost * opened, incomingTotal)
      const adjustment = carryingValue(state.position, quantity, value) - cost
      if (adjustment !== 0n) {
        this.push(id, {
          account: { kind: 'account', id },
          amount: moneyOf(state.unit, 0n),
          bookAmount: this.book(adjustment),
          fx: null,
        })
        this.difference(-adjustment, state.unit === 'CLF')
      }
    }
  }

  system(role: SystemAccountRole, minor: bigint) {
    this.movements.push(this.nominal(role, minor))
  }

  /** Redondeo de un pago en UF, en su propia cuenta para no confundirlo con el reajuste. */
  rounding(minor: bigint) {
    if (minor !== 0n) this.differences.push(this.nominal(minor > 0n ? 'rounding_loss' : 'rounding_gain', minor))
  }

  /** Débito: pérdida. Crédito: ganancia. */
  difference(minor: bigint, uf = false) {
    if (minor !== 0n)
      this.differences.push(
        this.nominal(uf ? (minor > 0n ? 'uf_loss' : 'uf_gain') : minor > 0n ? 'fx_loss' : 'fx_gain', minor),
      )
  }

  build(relatedEntryId: JournalDraft['relatedEntryId'] = null): BuiltOperation {
    const { idempotency: _idempotency, occurredOn, postedOn, description, ...intent } = this.operation
    const type = intent.type
    const draft: JournalDraft = {
      kind: type,
      occurredOn,
      postedOn,
      description,
      bookUnit: this.context.bookUnit,
      postings: [...this.movements, ...this.adjustments, ...this.differences],
      relatedEntryId,
      intent: OperationDetailsSchema.parse(intent),
      unmeasuredFx: [...this.unmeasured],
      unmeasuredUf: [...this.unmeasuredUf],
    }
    const unitOf = (ref: AccountRef) => (ref.kind === 'account' ? this.accounts.get(ref.id)?.unit : undefined)
    for (const id of this.moved) {
      const state = this.account(id)
      assertPosition(
        state.position ?? state.recorded ?? EMPTY,
        state.unit,
        this.context.bookUnit,
        state.position !== null,
      )
    }
    const positions = [...this.moved]
      .map((accountId) => ({ accountId, state: this.account(accountId) }))
      .map(({ accountId, state }) => ({ accountId, version: state.version }))
    const refunded = type === 'refund' ? (this.context.refundOf?.refunded ?? null) : null
    return {
      draft: OperationDraftSchema.parse(assertDraft(draft, unitOf)),
      basis: { positions, refunded },
      unmeasuredFx: [...this.unmeasured],
      unmeasuredUf: [...this.unmeasuredUf],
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
    const recorded = addPosting(state.recorded ?? state.position ?? EMPTY, posting)
    this.accounts.set(id, {
      ...state,
      recorded,
      position: state.position === null ? null : addPosting(state.position, posting),
    })
  }
}

/** Cargos declarados de una cuota, siempre en el mismo orden. */
function chargesOf(operation: Transfer): { role: 'interest' | 'fees' | 'insurance'; amount: Money }[] {
  const charges = operation.type === 'debt_payment' ? operation.charges : undefined
  return (['interest', 'fees', 'insurance'] as const).flatMap((role) => {
    const amount = charges?.[role] ?? null
    return amount === null ? [] : [{ role, amount }]
  })
}

type Transfer = Extract<RecordOperation, { type: 'own_transfer' | 'debt_payment' }>

/**
 * Transfiere el costo exacto. Solo el excedente que abre un sobregiro nuevo requiere cotización de la operación.
 */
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
  const charges = chargesOf(operation)
  if (charges.length > 0 && to.isCard) throw new Fault('invalid_input', 'card_charges')
  if (charges.some(({ amount }) => amount.unit !== to.unit)) throw new Fault('unit_mismatch')
  /** Todo lo que cubre el pago, en la unidad de destino: capital, interés y cargos. */
  const settled = moneyOf(
    to.unit,
    charges.reduce((sum, { amount }) => sum + minorOf(amount), minorOf(amountIn)),
  )
  // En la misma unidad, lo que no llega al destino es una comisión y debe declararse.
  if (from.unit === to.unit && out !== minorOf(settled)) throw new Fault('unbalanced', 'transfer_amounts')

  if (type === 'own_transfer' && from.unit === to.unit && from.unit !== bookUnit) {
    if (from.position === null) throw new Fault('review_required', 'carryover_cost_unknown')
    const value = (quantity: bigint) => minorOf(convert(moneyOf(from.unit, quantity), entry.quoteFor(from.unit)))
    const cost = -carryingValue(from.position, -out, value)
    entry.carry(fromAccountId, -out, -cost)
    // Si el destino estaba sobregirado, lo recibido paga ese saldo y eso sí realiza su diferencia.
    entry.carry(toAccountId, out, cost, out)
    // La comisión sí usa el saldo: se valoriza a la tasa de la operación.
    if (charge > 0n) entry.system('fees', -entry.move(fromAccountId, -charge))
    return entry.build()
  }

  // La comisión absorbe el redondeo conjunto, para que no aparezca como diferencia de cambio.
  const total = -entry.move(fromAccountId, -(out + charge))
  const sent = from.unit === bookUnit ? out : minorOf(convert(amountOut, entry.quoteFor(from.unit)))
  const principal = entry.move(toAccountId, minorOf(amountIn))
  if (charge > 0n) entry.system('fees', total - sent)
  // El pago se convierte completo y los cargos se reparten lo que no es capital: convertirlos por separado sumaría un
  // redondeo por cada uno.
  const received =
    charges.length === 0
      ? principal
      : to.unit === bookUnit
        ? minorOf(settled)
        : minorOf(convert(settled, entry.quoteFor(to.unit)))
  if (charges.length > 0) {
    const weights = charges.map(({ amount }) => minorOf(amount))
    const books = split(moneyOf(bookUnit, received - principal), weights)
    for (const [i, { role }] of charges.entries()) {
      const book = books[i]
      if (book !== undefined && minorOf(book) !== 0n) entry.system(role, minorOf(book))
    }
  }
  // En el pago en pesos de una deuda en UF, los UF deben ser los más cercanos a los pesos pagados, aunque ambos importes
  // ya coincidan en pesos. Cualquier otra diferencia puede ser un interés, una comisión o un pago incompleto.
  if (type === 'debt_payment' && from.unit === bookUnit && to.unit === 'CLF') {
    if (!isNearest(settled, amountOut, entry.quoteFor('CLF'))) {
      throw new Fault('review_required', 'uf_settlement_difference')
    }
    entry.rounding(sent - received)
    return entry.build()
  }
  // Los demás traspasos entre pesos y UF exigen coincidencia exacta.
  if (
    ((from.unit === 'CLF' && to.unit === bookUnit) || (to.unit === 'CLF' && from.unit === bookUnit)) &&
    sent !== received
  ) {
    throw new Fault('review_required', 'uf_settlement_difference')
  }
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
  const portion = operation.historicalPortion
  if (portion === null) throw new Fault('review_required', 'refund_evidence_missing')
  if (portion.amount.unit !== movement.amount.unit) throw new Fault('unit_mismatch', 'historical_portion')
  if (minorOf(refunded.otherBook) !== 0n) throw new Fault('review_required', 'legacy_refund_allocation')
  const amount = minorOf(operation.amount)
  const credited = minorOf(refunded.book)
  if (credited < 0n || credited > expense || minorOf(refunded.amount) < 0n || minorOf(refunded.amount) > spent) {
    throw new Fault('invalid_input', 'refund_basis')
  }
  const received = entry.move(operation.accountId, amount)

  const returned = minorOf(refunded.amount) + minorOf(portion.amount)
  if (returned > spent) throw new Fault('invalid_input', 'refund_exceeds_expense')
  // `credited` ya está acotado por `expense`, y la proporción también: el total descontado nunca supera el gasto.
  const due = divideRounded(expense * returned, spent) - credited
  const credit = due > 0n ? due : 0n
  entry.system('expense', -credit)
  if (
    (operation.amount.unit === portion.amount.unit && amount !== minorOf(portion.amount)) ||
    (movement.amount.unit === bookUnit && operation.amount.unit === bookUnit && credit !== received)
  ) {
    throw new Fault('review_required', 'refund_settlement_difference')
  }
  if (movement.amount.unit === 'CLF') {
    const officialValue = minorOf(convert(portion.amount, entry.quoteFor('CLF')))
    if (operation.amount.unit === bookUnit && officialValue !== received)
      throw new Fault('review_required', 'uf_settlement_difference')
    entry.difference(credit - officialValue, true)
    entry.difference(officialValue - received)
  } else {
    // Una compra en pesos devuelta en UF no tiene cambio de moneda: la diferencia sería un cargo o un descuento.
    if (operation.amount.unit === 'CLF' && movement.amount.unit === bookUnit && credit !== received)
      throw new Fault('review_required', 'uf_settlement_difference')
    entry.difference(credit - received)
  }
  return entry.build(operation.relatedEntryId)
}

/** Traduce la intención del usuario en un asiento balanceado. No escribe ni consulta nada. */
export const buildOperation = (operation: RecordOperation, context: OperationContext): Result<BuiltOperation> =>
  attempt(() => {
    const parsed = RecordOperationSchema.safeParse(operation)
    if (!parsed.success) throw new Fault('invalid_input', 'operation')
    operation = parsed.data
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
export const buildOpening = (
  command: OpenAccount,
  bookUnit: UnitCode,
  officialQuotes: readonly FxQuote[] = [],
): Result<OpenAccountRequest> =>
  attempt(() => {
    const parsed = OpenAccountSchema.safeParse(command)
    if (!parsed.success) throw new Fault('invalid_input', 'opening')
    command = parsed.data
    const { idempotency, name, institution, productKind, unit, openedOn, openingBalance, fxQuotes } = command
    const request = { idempotency, account: { name, institution, productKind, unit, openedOn } }
    if (openingBalance === null) return { ...request, opening: null, openingKnown: false }
    if (openingBalance.unit !== unit) throw new Fault('unit_mismatch')
    const natural = minorOf(openingBalance)
    if (natural === 0n) return { ...request, opening: null, openingKnown: true }

    const amount = moneyOf(unit, PRODUCT_CLASS[productKind] === 'asset' ? natural : -natural)
    const fx = unit === bookUnit ? null : requireQuote(fxQuotes, unit, bookUnit, openedOn, officialQuotes)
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
      unmeasuredFx: [],
      unmeasuredUf: [],
    }
    return { ...request, opening: assertDraft(opening, () => unit), openingKnown: true }
  })
