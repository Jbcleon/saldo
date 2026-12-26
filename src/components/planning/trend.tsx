import { ChevronDown } from 'lucide-react'
import type { MeasuredMoney, PeriodResult } from '@/contracts'
import { formatMonth } from '../ui/format'
import { isKnownZero, Measured } from '../ui/money'
import { BarRow, barsOf } from './bars'

const isNegative = (value: MeasuredMoney) => value.state !== 'unknown' && value.value.minor.startsWith('-')

/** Del mes más antiguo al actual. Ingresos y gastos comparten escala para poder compararlos. */
export function Trend({
  months,
  collapseDetails = false,
}: {
  months: readonly PeriodResult[]
  collapseDetails?: boolean
}) {
  const widths = barsOf(months.flatMap(({ income, expense }) => [income, expense]))
  const hasChart = months.length > 1 && widths.some((width) => width !== null && width > 0)
  const details = (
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
                color={isNegative(value) ? 'border border-ink-soft' : color}
              >
                <Measured value={value} />
                {isNegative(value) ? (
                  <span className="block text-ink-soft text-xs">Se anuló más de lo registrado en el mes.</span>
                ) : null}
              </BarRow>
            ))}
            <div className="flex items-baseline justify-between gap-4">
              <dt>Resultado</dt>
              <dd className="text-right">
                <Measured value={month.result} className="font-medium" />
              </dd>
            </div>
            {(
              [
                ['Diferencia de cambio realizada', month.fxRealized],
                ['Reajuste UF realizado', month.ufRealized],
              ] as const
            ).map(([label, value]) =>
              isKnownZero(value) ? null : (
                <div key={label} className="flex items-baseline justify-between gap-4">
                  <dt className="text-ink-soft">{label}</dt>
                  <dd className="text-right">
                    <Measured value={value} />
                  </dd>
                </div>
              ),
            )}
          </dl>
        </li>
      ))}
    </ol>
  )
  return (
    <>
      {hasChart ? (
        <div className="mb-4 rounded-xl border border-rule bg-paper p-4 sm:p-6" aria-hidden="true">
          <div className="mb-4 flex flex-wrap gap-4 text-ink-soft text-sm">
            <span className="flex items-center gap-2">
              <i className="size-2.5 rounded-full bg-brand" /> Ingresos
            </span>
            <span className="flex items-center gap-2">
              <i className="size-2.5 rounded-full bg-clay" /> Gastos
            </span>
          </div>
          <div className="flex gap-1 sm:gap-4">
            {months.map((month, index) => (
              <div key={month.from} className="min-w-0 flex-1 text-center">
                <div className="flex h-28 items-end justify-center gap-1 border-rule border-b">
                  {[
                    { width: widths[index * 2], color: 'bg-brand' },
                    { width: widths[index * 2 + 1], color: 'bg-clay' },
                  ].map(({ width, color }) => (
                    <span
                      key={color}
                      className={`w-2.5 rounded-t sm:w-4 ${color}`}
                      style={{ height: `${width ?? 0}%` }}
                    />
                  ))}
                </div>
                <span className="mt-2 block text-ink-soft text-xs">{formatMonth(month.from).slice(0, 3)}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {collapseDetails && months.length > 0 ? (
        <details className="group">
          <summary className="disclosure-trigger gap-2">
            <span className="group-open:hidden">Ver montos por mes</span>
            <span className="hidden group-open:inline">Ocultar montos por mes</span>
            <ChevronDown aria-hidden="true" className="size-4 group-open:rotate-180" />
          </summary>
          {details}
        </details>
      ) : (
        details
      )}
    </>
  )
}
