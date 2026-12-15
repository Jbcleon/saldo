import { type ImportNotice, PRODUCT_CLASS, type SourceSection } from '@/contracts'

/**
 * Comprueba que los movimientos expliquen la diferencia entre los saldos que informa la fuente. Es la única forma de notar
 * una fila perdida o un signo al revés, así que si falta un saldo también se dice. Los saldos son naturales: en una deuda,
 * lo que sale la aumenta.
 */
export function checkSection({ opening, closing, movements, statement, account }: SourceSection): ImportNotice[] {
  if (opening === null || closing === null) {
    // Un estado de cuenta se comprueba al conciliarlo con lo registrado.
    return movements.length === 0 || statement !== null ? [] : [{ code: 'totals_missing', locator: null }]
  }
  const debt = account.products.every((product) => PRODUCT_CLASS[product] === 'liability')
  let expected = BigInt(opening.minor)
  for (const { direction, amount } of movements) {
    expected += (direction === 'in') === debt ? -BigInt(amount.minor) : BigInt(amount.minor)
  }
  return expected === BigInt(closing.minor) ? [] : [{ code: 'balance_mismatch', locator: null }]
}
