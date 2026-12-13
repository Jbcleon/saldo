import Link from 'next/link'
import type { Commitment, Commitments } from '@/contracts'
import { formatFullDay, formatMonth } from '../ui/format'
import { Measured } from '../ui/money'
import { BarRow, barsOf } from './bars'

export const COMMITMENT_LABEL: Record<Commitment['kind'], string> = {
  statement: 'Estado de cuenta',
  next_statement: 'Próximo estado de cuenta',
  installments: 'Cuotas',
  undated: 'Deuda sin fecha de pago',
}

export function CommitmentList({ items }: { items: readonly Commitment[] }) {
  return (
    <ul className="divide-y divide-rule">
      {items.map((item) => (
        <li
          key={`${item.accountId}-${item.kind}-${item.dueOn}`}
          className="flex items-baseline justify-between gap-4 py-3 text-sm"
        >
          <div className="min-w-0">
            <Link href={`/tarjetas/${item.accountId}`} className="font-medium underline-offset-4 hover:underline">
              {item.accountName}
            </Link>
            <p className="text-ink-soft">
              {COMMITMENT_LABEL[item.kind]}
              {item.dueOn ? ` · vence el ${formatFullDay(item.dueOn)}` : ''}
              {item.overdue ? <span className="font-medium text-negative"> · Vencido</span> : null}
            </p>
          </div>
          <Measured value={item.amount} className="shrink-0 text-right font-medium" />
        </li>
      ))}
    </ul>
  )
}

/** Totales por unidad: nunca se convierten ni se suman entre sí. */
export function CommitmentTotals({ totals }: { totals: Commitments['totals'] }) {
  return (
    <dl className="card-figures">
      {totals.map(({ unit, amount }) => (
        <div key={unit}>
          <dt>Total en {unit === 'CLF' ? 'UF' : unit}</dt>
          <dd>
            <Measured value={amount} className="font-medium text-2xl tracking-tight" />
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function CommitmentMonths({ months }: { months: Commitments['months'] }) {
  const units = [...new Set(months.flatMap(({ totals }) => totals.map(({ unit }) => unit)))]
  return units.map((unit) => {
    const rows = months.flatMap(({ from, totals }) =>
      totals.filter((total) => total.unit === unit).map(({ amount }) => ({ from, amount })),
    )
    const widths = barsOf(rows.map(({ amount }) => amount))
    return (
      <dl key={unit} className="mt-4 space-y-4 text-sm">
        {rows.map(({ from, amount }, index) => (
          <BarRow
            key={from}
            term={`${formatMonth(from)} ${from.slice(0, 4)}`}
            width={widths[index] ?? null}
            color="bg-clay"
          >
            <Measured value={amount} className="font-medium" />
          </BarRow>
        ))}
      </dl>
    )
  })
}

/** Lo que no está en los totales se muestra siempre, para que no parezcan completos. */
export function CommitmentGaps({ undated, unscheduled }: Pick<Commitments, 'undated' | 'unscheduled'>) {
  if (undated.length === 0 && unscheduled.length === 0) return null
  return (
    <div className="space-y-3">
      <p className="text-ink-soft text-sm">No están incluidos en los totales.</p>
      {undated.length > 0 ? <CommitmentList items={undated} /> : null}
      {unscheduled.length > 0 ? (
        <ul className="divide-y divide-rule">
          {unscheduled.map(({ accountId, accountName }) => (
            <li key={accountId} className="py-3 text-sm">
              <Link href={`/cuentas/${accountId}`} className="font-medium underline-offset-4 hover:underline">
                {accountName}
              </Link>
              <p className="text-ink-soft">Crédito sin calendario de pagos conocido.</p>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
