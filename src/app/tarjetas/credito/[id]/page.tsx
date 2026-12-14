import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { readPlanning } from '@/application/planning'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError } from '@/components/ui/states'
import { AccountIdSchema, PRODUCT_CLASS } from '@/contracts'
import { isLiquidKind } from '@/domain/planning'
import { planningOf } from '../../../_data/planning'
import { getSession } from '../../../_data/reader'
import { Loan } from './view'

export const metadata: Metadata = { title: 'Crédito' }

export default async function LoanPage({ params }: { params: Promise<{ id: string }> }) {
  const session = getSession()
  const planning = planningOf(session)
  const id = AccountIdSchema.safeParse((await params).id)
  if (!session || !planning || !id.success) notFound()
  const [read, accounts, movements] = await Promise.all([
    readPlanning(null, { planning }),
    session.reader.accounts(),
    session.reader.movements({
      accountId: id.data,
      status: null,
      from: null,
      to: null,
      search: null,
      cursor: null,
      limit: 100,
    }),
  ])
  if (!read.ok || !accounts.ok || !movements.ok) {
    return (
      <>
        <PageHeader title="Crédito" />
        <LoadError />
      </>
    )
  }
  const account = accounts.value.find((item) => item.id === id.data)
  if (!account || account.productKind === 'credit_card' || PRODUCT_CLASS[account.productKind] !== 'liability')
    notFound()
  const schedule = read.value.basis.loans.find((loan) => loan.accountId === account.id) ?? null
  const linked = new Set(schedule?.settled.flatMap(({ entryIds }) => entryIds))
  return (
    <>
      <PageHeader title={account.name} />
      <Loan
        account={account}
        schedule={schedule}
        summary={read.value.loans.find((loan) => loan.accountId === account.id) ?? null}
        sources={accounts.value.filter((item) => item.status === 'open' && isLiquidKind(item.productKind))}
        payments={movements.value.items.filter(
          (item) =>
            item.kind === 'debt_payment' && item.status !== 'reversed' && item.entryId && !linked.has(item.entryId),
        )}
        today={read.value.basis.overview.today}
      />
    </>
  )
}
