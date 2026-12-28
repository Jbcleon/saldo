import type { LedgerReader } from '@/application/ports'
import type { MeasuredAggregateMoney, PeriodResult, Result, StatementTotals } from '@/contracts'

function addClp(value: MeasuredAggregateMoney, amount: bigint): MeasuredAggregateMoney {
  if (amount === 0n || value.state === 'unknown' || value.value.unit !== 'CLP') return value
  return { ...value, value: { ...value.value, minor: (BigInt(value.value.minor) + amount).toString() } }
}

export async function includeStatementTotals(reader: LedgerReader, trend: Result<PeriodResult[]>) {
  if (!trend.ok || !reader.statementTotals)
    return { trend, statementByMonth: new Map<string, StatementTotals>(), included: false, unavailable: false }
  const totals = await Promise.all(
    trend.value.map((month) => reader.statementTotals?.({ from: month.from, to: month.to })),
  )
  let included = false
  const months = trend.value.map((month, index) => {
    const archived = totals[index]
    if (!archived?.ok) return month
    const income = BigInt(archived.value.income)
    const expense = BigInt(archived.value.expense)
    included ||= income !== 0n || expense !== 0n
    return {
      ...month,
      income: addClp(month.income, income),
      expense: addClp(month.expense, expense),
      result: addClp(month.result, income - expense),
    }
  })
  const statementByMonth = new Map<string, StatementTotals>()
  for (const [index, month] of trend.value.entries()) {
    const amount = totals[index]
    if (amount?.ok) statementByMonth.set(month.from, amount.value)
  }
  return {
    trend: { ok: true as const, value: months },
    statementByMonth,
    included,
    unavailable: totals.some((total) => !total?.ok),
  }
}
