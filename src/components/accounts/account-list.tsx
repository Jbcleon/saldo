import { CreditCard, Landmark, Wallet } from 'lucide-react'
import Link from 'next/link'
import { type AccountSummary, PRODUCT_CLASS } from '@/contracts'
import { formatFullDay, PRODUCT_LABEL } from '../ui/format'
import { Measured } from '../ui/money'
import { QuoteNote } from '../ui/quote-note'

export type Grouping = 'producto' | 'institucion'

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
}: {
  account: AccountSummary
  groupedBy?: Grouping | undefined
  /** En modo local la fila abre el detalle de la cuenta; en la demostración, sus movimientos. */
  detailed?: boolean
}) {
  const detail = [
    groupedBy === 'producto' ? null : PRODUCT_LABEL[account.productKind],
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
          <Measured value={account.balance} className="font-semibold text-lg" />
          {foreign ? (
            <span className="block text-ink-soft text-sm">
              {account.baseBalance.state === 'unknown' ? <span className="block">En pesos</span> : null}
              <Measured value={account.baseBalance} />
              <QuoteNote applied={account.baseQuote} />
            </span>
          ) : null}
        </span>
      </Link>
    </li>
  )
}

export function AccountList({
  accounts,
  groupedBy,
  detailed,
}: {
  accounts: AccountSummary[]
  groupedBy?: Grouping | undefined
  detailed?: boolean
}) {
  return (
    <ul className="-mx-2 divide-y divide-rule">
      {accounts.map((account) => (
        <AccountRow key={account.id} account={account} groupedBy={groupedBy} detailed={detailed ?? false} />
      ))}
    </ul>
  )
}
