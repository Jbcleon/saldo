import Link from 'next/link'
import type { AccountSummary, AccountValuation } from '@/contracts'
import { Measured } from '../ui/money'

/** Cuentas en otra unidad: cuánto costó el saldo, cuánto vale hoy y el efecto en el patrimonio. */
export function Valuations({
  valuations,
  accounts,
}: {
  valuations: readonly AccountValuation[]
  accounts: readonly AccountSummary[]
}) {
  return (
    <ul className="divide-y divide-rule">
      {valuations.map((item) => (
        <li key={item.accountId} className="py-4">
          <h3 className="font-medium">
            <Link href={`/cuentas/${item.accountId}`} className="underline-offset-4 hover:underline">
              {accounts.find(({ id }) => id === item.accountId)?.name ?? 'Cuenta'}
            </Link>
          </h3>
          <dl className="card-figures mt-2">
            {(
              [
                ['Saldo', item.balance],
                ['Costo', item.cost],
                ['Valor hoy', item.value],
                // Positivo es ganancia, también en una deuda.
                [directionOf(item) ?? 'Diferencia sin realizar', item.unrealized],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <Measured value={value} />
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  )
}

/** La dirección se escribe, además del signo. */
function directionOf({ unrealized }: AccountValuation): string | null {
  if (unrealized.state === 'unknown' || unrealized.value.minor === '0') return null
  return unrealized.value.minor.startsWith('-') ? 'Pérdida sin realizar' : 'Ganancia sin realizar'
}
