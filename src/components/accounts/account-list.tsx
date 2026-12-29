import { CreditCard, Landmark, Wallet } from 'lucide-react'
import Link from 'next/link'
import { type AccountSummary, PRODUCT_CLASS } from '@/contracts'
import { formatFullDay, PRODUCT_LABEL } from '../ui/format'
import { Measured } from '../ui/money'
import { QuoteNote } from '../ui/quote-note'

export type Grouping = 'producto' | 'institucion'

const magnitude = ({ baseBalance }: AccountSummary) => {
  if (baseBalance.state === 'unknown') return null
  const value = BigInt(baseBalance.value.minor)
  return value < 0n ? -value : value
}

/** El mayor saldo en pesos de un lado, como escala común de sus barras. */
export const largestBalance = (accounts: AccountSummary[]) =>
  accounts.reduce((max, account) => {
    const value = magnitude(account) ?? 0n
    return value > max ? value : max
  }, 0n)

/** Ancho de la barra en porcentaje. Solo dibuja: sin saldo conocido o sin escala no hay barra, tampoco una vacía. */
export function barWidth(account: AccountSummary, largest: bigint): number | null {
  const value = magnitude(account)
  return value === null || largest <= 0n ? null : Number((value * 1000n) / largest) / 10
}

export function groupAccounts(accounts: AccountSummary[], by: Grouping): [string, AccountSummary[]][] {
  const groups = new Map<string, AccountSummary[]>()
  for (const account of accounts) {
    const key = by === 'producto' ? PRODUCT_LABEL[account.productKind] : (account.institution ?? 'Sin institución')
    const group = groups.get(key)
    if (group) group.push(account)
    else groups.set(key, [account])
  }
  return [...groups]
}

/** `groupedBy` evita repetir en cada fila lo que ya dice el título del grupo. */
export function AccountRow({
  account,
  groupedBy,
  detailed = false,
  largest = 0n,
}: {
  account: AccountSummary
  groupedBy?: Grouping | undefined
  /** En modo local la fila abre el detalle de la cuenta; en la demostración, sus movimientos. */
  detailed?: boolean
  largest?: bigint
}) {
  const width = barWidth(account, largest)
  const detail = [
    groupedBy === 'producto' ||
    PRODUCT_LABEL[account.productKind].toLocaleLowerCase('es-CL') === account.name.trim().toLocaleLowerCase('es-CL')
      ? null
      : PRODUCT_LABEL[account.productKind],
    groupedBy === 'institucion' ? null : account.institution,
  ]
    .filter(Boolean)
    .join(', ')
  const debt = PRODUCT_CLASS[account.productKind] === 'liability'
  // Con saldo original conocido, un valor en pesos desconocido también se muestra: ocultarlo parecería cero.
  const foreign = account.unit !== 'CLP' && account.balance.state !== 'unknown'
  return (
    <li>
      <Link href={detailed ? `/cuentas/${account.id}` : `/movimientos?accountId=${account.id}`} className="account-row">
        <span className="account-identity">
          <span aria-hidden="true" className="account-symbol">
            {debt ? (
              <CreditCard className="size-4" />
            ) : account.productKind === 'cash' ? (
              <Wallet className="size-4" />
            ) : (
              <Landmark className="size-4" />
            )}
          </span>
          <span className="account-meta">
            <span className="block break-words font-medium">{account.name}</span>
            <span className="block text-ink-soft text-sm empty:hidden">{detail}</span>
            {account.status === 'closed' ? <span className="block text-ink-soft text-sm">Cerrada</span> : null}
            {account.lastPostedOn ? (
              <span className="block text-ink-soft text-sm">
                Último registro: {formatFullDay(account.lastPostedOn)}
              </span>
            ) : null}
          </span>
        </span>
        <span className="ml-auto max-w-full text-right">
          {debt ? <span className="block text-ink-soft text-sm">Debes</span> : null}
          <Measured value={account.balance} className="font-semibold text-lg" plain />
          {foreign ? (
            <span className="block text-ink-soft text-sm">
              {account.baseBalance.state === 'unknown' ? <span className="block">En pesos</span> : null}
              <Measured value={account.baseBalance} plain />
            </span>
          ) : null}
        </span>
        {width === null ? null : (
          <span aria-hidden="true" className="account-bar">
            <span className={debt ? 'bg-clay' : 'bg-brand'} style={{ width: `${width}%` }} />
          </span>
        )}
      </Link>
      {foreign && account.baseQuote ? (
        <div className="px-2 text-right">
          <QuoteNote applied={account.baseQuote} />
        </div>
      ) : null}
    </li>
  )
}

export function AccountList({
  accounts,
  groupedBy,
  detailed,
  largest,
}: {
  accounts: AccountSummary[]
  groupedBy?: Grouping | undefined
  detailed?: boolean
  largest?: bigint | undefined
}) {
  return (
    <ul className="-mx-2 divide-y divide-rule">
      {accounts.map((account) => (
        <AccountRow
          key={account.id}
          account={account}
          groupedBy={groupedBy}
          detailed={detailed ?? false}
          largest={largest ?? 0n}
        />
      ))}
    </ul>
  )
}
