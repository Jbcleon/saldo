import { describe, expect, it } from 'vitest'
import { demoReader } from '../../../src/app/_data/demo-reader'
import { barWidth, largestBalance } from '../../../src/components/accounts/account-list'

describe('barras de saldo por cuenta', () => {
  it('son proporcionales al mayor saldo y no se dibujan sin dato', async () => {
    const result = await demoReader().accounts()
    if (!result.ok) throw new Error('sin cuentas')
    const largest = largestBalance(result.value)
    const widths = result.value.map((account) => barWidth(account, largest))
    expect(Math.max(...widths.map((width) => width ?? 0))).toBe(100)
    result.value.forEach((account, index) => {
      expect(widths[index] === null).toBe(account.baseBalance.state === 'unknown')
    })
  })
})
