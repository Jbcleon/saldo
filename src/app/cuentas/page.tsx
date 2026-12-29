import { Archive, ChevronDown, CreditCard, Landmark, Wallet } from 'lucide-react'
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

function Side({ title, accounts, grouping, detailed, icon: Icon }: SideProps & { icon: typeof Landmark }) {
  const largest = largestBalance(accounts)
  if (accounts.length === 0) return null
  return (
    <section className="min-w-0 rounded-xl border border-rule bg-surface">
      <div className="flex items-center gap-3 rounded-t-xl border-rule border-b bg-paper px-4 py-3.5 sm:px-5">
        <Icon aria-hidden="true" className="size-5 shrink-0 text-brand" />
        <h2 className="font-medium text-lg">{title}</h2>
      </div>
      <div className="space-y-5 p-4 sm:p-5">
        {largest > 0n ? (
          <p className="text-ink-soft text-sm">
            Las barras comparan cada saldo con el mayor de esta sección, en moneda principal.
          </p>
        ) : null}
        {groupAccounts(accounts, grouping).map(([name, group]) => (
          <div key={name}>
            <h3 className="text-ink-soft text-sm">{name}</h3>
            <AccountList accounts={group} groupedBy={grouping} detailed={detailed} largest={largest} />
          </div>
        ))}
      </div>
    </section>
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
  const assets = activeAccounts.filter((account) => PRODUCT_CLASS[account.productKind] === 'asset')
  const debts = activeAccounts.filter((account) => PRODUCT_CLASS[account.productKind] === 'liability')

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
        <div className="space-y-6">
          <section
            aria-labelledby="net-worth"
            className="flex flex-wrap items-end justify-between gap-4 rounded-xl border border-rule bg-paper p-4 sm:p-6"
          >
            <div className="min-w-0 max-w-full">
              <h2 id="net-worth" className="flex items-center gap-2 font-medium text-ink-soft text-sm">
                <Wallet aria-hidden="true" className="size-4 text-brand" />
                Patrimonio
              </h2>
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
          </section>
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
            <div className={cn('grid items-start gap-5', assets.length > 0 && debts.length > 0 && 'lg:grid-cols-2')}>
              <Side title="Lo que tienes" accounts={assets} icon={Landmark} grouping={grouping} detailed={local} />
              <Side title="Lo que debes" accounts={debts} icon={CreditCard} grouping={grouping} detailed={local} />
            </div>
          ) : (
            <Notice title="No tienes cuentas activas">Puedes consultar el historial en Cuentas cerradas.</Notice>
          )}
          {closedAccounts.length > 0 ? (
            <details className="group rounded-xl border border-rule bg-surface">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-xl bg-paper px-4 py-3.5 font-medium group-open:rounded-b-none sm:px-5 [&::-webkit-details-marker]:hidden">
                <Archive aria-hidden="true" className="size-5 shrink-0 text-brand" />
                <span className="flex-1">Cuentas cerradas ({closedAccounts.length})</span>
                <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-ink-soft group-open:rotate-180" />
              </summary>
              <div className="border-rule border-t p-4 sm:p-5">
                <AccountList accounts={closedAccounts} detailed={local} />
              </div>
            </details>
          ) : null}
        </div>
      )}
    </>
  )
}
