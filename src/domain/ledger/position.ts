import { type AccountPosition, type Posting, PRODUCT_CLASS, type UnitCode } from '@/contracts'
import { Fault } from '../fault'
import { minorOf, moneyOf } from '../money/money'
import { abs, divideRounded } from '../money/rounding'

/**
 * Saldo de una cuenta con signo contable: débito positivo, crédito negativo. `quantity` está en la unidad de la
 * cuenta y `cost` es su valor contable, en la unidad de contabilización.
 */
export type Position = { readonly quantity: bigint; readonly cost: bigint }

export const EMPTY: Position = { quantity: 0n, cost: 0n }

export const addPosting = (position: Position, posting: Pick<Posting, 'amount' | 'bookAmount'>): Position => ({
  quantity: position.quantity + minorOf(posting.amount),
  cost: position.cost + minorOf(posting.bookAmount),
})

/** Comprueba el estado final, después de todos los ajustes; los estados intermedios no son posiciones confirmadas. */
export function assertPosition(position: Position, unit: UnitCode, bookUnit: UnitCode, known = true): Position {
  moneyOf(unit, position.quantity)
  moneyOf(bookUnit, position.cost)
  if (unit === bookUnit && position.quantity !== position.cost) throw new Fault('invalid_input', 'same_unit_cost')
  if (
    known &&
    (position.quantity === 0n
      ? position.cost !== 0n
      : position.cost !== 0n && position.quantity > 0n !== position.cost > 0n)
  ) {
    throw new Fault('invalid_input', 'cost_sign')
  }
  return position
}

const reduces = (position: Position, quantity: bigint) =>
  position.quantity !== 0n && quantity !== 0n && position.quantity > 0n !== quantity > 0n

/**
 * Valor contable que debe mover `quantity` para que el saldo conserve su costo promedio ponderado. Si el movimiento
 * aumenta el saldo, es su valor a la tasa de la operación. Si lo cruza, sale todo el costo y solo el excedente entra
 * a esa tasa; por eso `valueAt` se llama únicamente con la parte que abre saldo.
 */
export function carryingValue(position: Position, quantity: bigint, valueAt: (opened: bigint) => bigint): bigint {
  if (!reduces(position, quantity)) return valueAt(quantity)
  if (abs(quantity) <= abs(position.quantity)) {
    return -divideRounded(position.cost * abs(quantity), abs(position.quantity))
  }
  return -position.cost + valueAt(position.quantity + quantity)
}

/** Cuenta con los datos que necesita el motor. Los entrega la capa de lectura, siempre del propietario de la sesión. */
export type AccountState = {
  readonly unit: UnitCode
  readonly class: 'asset' | 'liability'
  readonly isCard: boolean
  readonly status: 'open' | 'closed'
  readonly version: number
  /** `null` si el saldo de apertura es desconocido: el costo no se puede medir. */
  readonly position: Position | null
  /** Suma registrada, incluso si falta la apertura. Necesaria para comprobar límites de las filas acumuladas. */
  readonly recorded?: Position
}

export const accountStateOf = (account: AccountPosition): AccountState => ({
  unit: account.unit,
  class: PRODUCT_CLASS[account.productKind],
  isCard: account.productKind === 'credit_card',
  status: account.status,
  version: account.version,
  position: account.openingKnown ? { quantity: minorOf(account.quantity), cost: minorOf(account.cost) } : null,
  recorded: { quantity: minorOf(account.quantity), cost: minorOf(account.cost) },
})
