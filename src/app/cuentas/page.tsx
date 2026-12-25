import type { Metadata } from 'next'
import Link from 'next/link'
import { AccountList, type Grouping, groupAccounts, largestBalance } from '@/components/accounts/account-list'
import { Valuations } from '@/components/accounts/valuations'
import { buttonStyles } from '@/components/ui/button'
import { cn } from '@/components/ui/cn'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { isKnownZero, Measured } from '@/components/ui/money'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { type AccountSummary, PRODUCT_CLASS } from '@/contracts'
import { first, getMode, getReader, type SearchParams } from '../_data/reader'

export const metadata: Metadata = { title: 'Cuentas' }

type SideProps = { title: string; accounts: AccountSummary[]; grouping: Grouping; detailed: boolean }

function Side({ title, accounts, grouping, detailed }: SideProps) {
  const largest = largestBalance(accounts)
  if (accounts.length === 0) return null
  return (
    <Section title={title}>
      <div className="space-y-6">
        {groupAccounts(accounts, grouping).map(([name, group]) => (
          <div key={name}>
            <h3 className="text-ink-soft text-sm">{name}</h3>
            <AccountList accounts={group} groupedBy={grouping} detailed={detailed} largest={largest} />
          </div>
        ))}
      </div>
    </Section>
  )
}

export default async function AccountsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const grouping: Grouping = first(params.agrupar) === 'producto' ? 'producto' : 'institucion'
  const reader = getReader(params)
  const local = getMode() !== 'demo'
  const [accounts, overview] = await Promise.all([reader.accounts(), reader.overview()])

  if (!accounts.ok || !overview.ok) {
    return (
      <>
        <PageHeader title="Cuentas" />
        <LoadError />
      </>
    )
  }

  const activeAccounts = accounts.value.filter((account) => account.status === 'open')
  const closedAccounts = accounts.value.filter((account) => account.status === 'closed')
  const isDebt = (account: AccountSummary) => PRODUCT_CLASS[account.productKind] === 'liability'

  return (
    <>
      <PageHeader title="Cuentas">
        {local ? (
          <Link href="/cuentas/nueva" className={buttonStyles({ variant: 'primary' })}>
            Agregar cuenta
          </Link>
        ) : null}
      </PageHeader>

      {accounts.value.length === 0 ? (
        <Notice title="Todavía no tienes cuentas">
          {local ? 'Agrega una cuenta para ver su saldo.' : 'Aquí aparecerán tus cuentas y sus saldos.'}
        </Notice>
      ) : (
        <div className="space-y-10">
          <div className="flex flex-wrap items-center justify-between gap-4 border-rule border-b pb-4">
            <div className="min-w-0 max-w-full">
              <p className="text-ink-soft text-sm">Patrimonio</p>
              <Measured value={overview.value.netWorth} className="portfolio-amount account-overview-amount" />
            </div>
            <DetailDialog title="Patrimonio" trigger="Ver patrimonio" className="disclosure-trigger">
              <dl className="portfolio-notes">
                <div>
                  <dt>Lo que tienes</dt>
                  <dd>
                    <Measured value={overview.value.assets} />
                  </dd>
                </div>
                <div>
                  <dt>Lo que debes</dt>
                  <dd>
                    <Measured value={overview.value.liabilities} />
                  </dd>
                </div>
                <div>
                  <dt>Diferencia de cambio sin realizar</dt>
                  <dd>
                    <Measured value={overview.value.fxUnrealized} />
                  </dd>
                </div>
                {isKnownZero(overview.value.ufUnrealized) ? null : (
                  <div>
                    <dt>Reajuste UF sin realizar</dt>
                    <dd>
                      <Measured value={overview.value.ufUnrealized} />
                    </dd>
                  </div>
                )}
              </dl>
              {overview.value.valuations.length > 0 ? (
                <Section title="En otra moneda">
                  <Valuations valuations={overview.value.valuations} accounts={accounts.value} />
                </Section>
              ) : null}
            </DetailDialog>
          </div>
          {activeAccounts.length > 1 ? (
            <nav
              aria-label="Agrupar cuentas"
              className="inline-flex max-w-full flex-wrap gap-1 rounded-lg bg-paper p-1"
            >
              {(
                [
                  ['institucion', 'Por institución'],
                  ['producto', 'Por producto'],
                ] as const
              ).map(([value, label]) => (
                <Link
                  key={value}
                  href={`/cuentas?agrupar=${value}`}
                  aria-current={grouping === value ? 'true' : undefined}
                  className={cn(
                    'flex min-h-11 items-center rounded-md px-4 text-sm',
                    grouping === value ? 'bg-surface font-medium text-brand' : 'hover:bg-tint',
                  )}
                >
                  {label}
                </Link>
              ))}
            </nav>
          ) : null}
          {activeAccounts.length > 0 ? (
            <div className="grid gap-10 lg:grid-cols-2">
              <Side
                title="Lo que tienes"
                accounts={activeAccounts.filter((account) => !isDebt(account))}
                grouping={grouping}
                detailed={local}
              />
              <Side
                title="Lo que debes"
                accounts={activeAccounts.filter(isDebt)}
                grouping={grouping}
                detailed={local}
              />
            </div>
          ) : (
            <Notice title="No tienes cuentas activas">Puedes consultar el historial en Cuentas cerradas.</Notice>
          )}
          {closedAccounts.length > 0 ? (
            <details className="border-rule border-t pt-4">
              <summary className="disclosure-trigger">Cuentas cerradas ({closedAccounts.length})</summary>
              <div className="mt-4">
                <AccountList accounts={closedAccounts} detailed={local} />
              </div>
            </details>
          ) : null}
        </div>
      )}
    </>
  )
}
