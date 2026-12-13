import type { PeriodResult } from '@/contracts'
import { formatMonth } from '../ui/format'
import { Measured } from '../ui/money'
import { BarRow, barsOf } from './bars'

/** Del mes más antiguo al actual. Ingresos y gastos comparten escala para poder compararlos. */
export function Trend({ months }: { months: readonly PeriodResult[] }) {
  const widths = barsOf(months.flatMap(({ income, expense }) => [income, expense]))
  return (
    <ol className="divide-y divide-rule">
      {months.map((month, index) => (
        <li key={month.from} className="py-4 text-sm">
          <h3 className="font-medium">
            {formatMonth(month.from)} {month.from.slice(0, 4)}
          </h3>
          <dl className="mt-2 space-y-2">
            {(
              [
                ['Ingresos', month.income, widths[index * 2], 'bg-brand'],
                ['Gastos', month.expense, widths[index * 2 + 1], 'bg-clay'],
              ] as const
            ).map(([label, value, width, color]) => (
              <BarRow
                key={label}
                term={<span className="text-ink-soft">{label}</span>}
                width={width ?? null}
                color={color}
              >
                <Measured value={value} />
              </BarRow>
            ))}
            <div className="flex items-baseline justify-between gap-4">
              <dt>Resultado</dt>
              <dd className="text-right">
                <Measured value={month.result} className="font-medium" />
              </dd>
            </div>
          </dl>
        </li>
      ))}
    </ol>
  )
}
