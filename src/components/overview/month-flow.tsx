import type { MeasuredMoney, Overview } from '@/contracts'
import { Detail } from '../ui/detail'
import { isKnownZero, Measured } from '../ui/money'

/** Únicamente magnitudes comparables. El cociente dibuja; los importes siguen exactos. */
export function flowWidths(income: MeasuredMoney, expense: MeasuredMoney): [number, number] | null {
  if (income.state === 'unknown' || expense.state === 'unknown') return null
  if (income.value.unit !== expense.value.unit || income.value.scale !== expense.value.scale) return null
  const values = [BigInt(income.value.minor), BigInt(expense.value.minor)] as const
  if (values.some((value) => value < 0n)) return null
  const max = values[0] > values[1] ? values[0] : values[1]
  if (max === 0n) return [0, 0]
  return [Number((values[0] * 1000n) / max) / 10, Number((values[1] * 1000n) / max) / 10]
}

export function MonthFlow({ month }: { month: Overview['month'] }) {
  const widths = flowWidths(month.income, month.expense)
  return (
    <div>
      <dl className="space-y-6">
        {(
          [
            ['Ingresos', month.income, 'bg-brand'],
            ['Gastos', month.expense, 'bg-clay'],
          ] as const
        ).map(([label, value, color], i) => (
          <div key={label} className="relative flex items-baseline justify-between gap-4 pb-4 text-sm">
            <dt>{label}</dt>
            <dd>
              <Measured value={value} className="font-medium text-lg tracking-tight" />
              {widths ? (
                <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1.5 rounded-sm bg-paper">
                  <div className={`h-full rounded-sm ${color}`} style={{ width: `${widths[i]}%` }} />
                </div>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
      <dl className="flex items-baseline justify-between gap-4 border-rule border-t pt-4 text-sm">
        <dt className="font-medium">Resultado del mes</dt>
        <dd className="text-right">
          <Measured value={month.result} className="font-semibold text-lg tracking-tight" />
        </dd>
      </dl>
      <Detail label="Qué incluye">
        <p>
          Importes del ledger registrados en el período. Esta cifra excluye cartolas históricas, movimientos por revisar
          y provisionales.
        </p>
        <dl className="mt-3">
          <dt className="text-ink-soft">Diferencia de cambio realizada</dt>
          <dd className="mt-1">
            <Measured value={month.fxRealized} />
          </dd>
          {isKnownZero(month.ufRealized) ? null : (
            <>
              <dt className="mt-3 text-ink-soft">Reajuste UF realizado</dt>
              <dd className="mt-1">
                <Measured value={month.ufRealized} />
              </dd>
            </>
          )}
          {isKnownZero(month.ufRounding) ? null : (
            <>
              <dt className="mt-3 text-ink-soft">Redondeo de pagos en UF</dt>
              <dd className="mt-1">
                <Measured value={month.ufRounding} />
              </dd>
            </>
          )}
        </dl>
      </Detail>
    </div>
  )
}
