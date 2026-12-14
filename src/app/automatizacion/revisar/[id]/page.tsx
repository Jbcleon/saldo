import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { readImports } from '@/application/ingestion/review'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError } from '@/components/ui/states'
import { first, getSession, type SearchParams } from '../../../_data/reader'
import { Review } from './view'

export const metadata: Metadata = { title: 'Revisar' }

export default async function ReviewImportPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: SearchParams
}) {
  const session = getSession()
  if (!session) notFound()
  const { id } = await params
  const [detail, imports, accounts, categories] = await Promise.all([
    session.imports.record(id),
    readImports(session),
    session.reader.accounts(),
    session.categories.list(),
  ])
  if (!detail.ok && (detail.error.code === 'not_found' || detail.error.code === 'invalid_input')) notFound()
  const chosen = first((await searchParams).tipo) ?? ''
  return (
    <>
      <PageHeader title="Revisar">
        <Link href="/automatizacion" className="text-brand underline underline-offset-4">
          Volver a Automatización
        </Link>
      </PageHeader>
      {detail.ok && imports.ok && accounts.ok && categories.ok ? (
        <Review
          record={detail.value.record}
          proposal={imports.value.proposals.find((proposal) => proposal.recordId === id) ?? null}
          basis={imports.value.basis}
          accounts={accounts.value}
          categories={categories.value}
          chosen={chosen}
        />
      ) : (
        <LoadError />
      )}
    </>
  )
}
