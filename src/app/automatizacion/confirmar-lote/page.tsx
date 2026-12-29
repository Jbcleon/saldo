import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { BATCH_SIZE, readyPurchases } from '@/application/ingestion/batch-review'
import { readImports } from '@/application/ingestion/review'
import { ActionForm } from '@/components/forms/action-form'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import type { ImportBasis, ImportProposal } from '@/contracts'
import { getSession } from '../../_data/reader'
import { confirmBatch } from './actions'
import { reviewKey } from './review-key'
import { BatchSelection } from './selection'

export const metadata: Metadata = { title: 'Confirmar en lote' }

export default async function ConfirmBatchPage() {
  const session = getSession()
  if (!session) notFound()
  const [imports, accounts, categories] = await Promise.all([
    readImports(session),
    session.reader.accounts(),
    session.categories.list(),
  ])
  return (
    <>
      <PageHeader title="Confirmar en lote">
        <Link href="/automatizacion" className={buttonStyles()}>
          Volver a Automatización
        </Link>
      </PageHeader>
      {!imports.ok || !accounts.ok || !categories.ok ? (
        <LoadError />
      ) : (
        <BatchReview imports={imports.value} accounts={accounts.value} categories={categories.value} />
      )}
    </>
  )
}

type Names = readonly { id: string; name: string }[]

function BatchReview({
  imports,
  accounts,
  categories,
}: {
  imports: { basis: ImportBasis; proposals: ImportProposal[] }
  accounts: Names
  categories: Names
}) {
  const { basis, proposals } = imports
  const purchases = readyPurchases(basis, proposals).slice(0, BATCH_SIZE)
  if (!purchases.length) {
    return (
      <Notice title="No hay compras listas para confirmar en lote">
        Revisa en Automatización los avisos sin cuenta vinculada o con posibles duplicados.
      </Notice>
    )
  }

  const accountNames = new Map(accounts.map(({ id, name }) => [id, name]))
  const categoryNames = new Map(categories.map(({ id, name }) => [id, name]))
  return (
    <ActionForm action={confirmBatch} submitLabel="Confirmar compras seleccionadas">
      <BatchSelection
        key={purchases.map(reviewKey).join(':')}
        purchases={purchases.map((purchase) => {
          const { accountId, occurredOn, description, amount } = purchase.operation
          const categoryId = purchase.splits[0]?.categoryId
          return {
            key: reviewKey(purchase),
            description,
            occurredOn,
            accountId,
            account: accountNames.get(accountId) ?? 'Cuenta',
            category: (categoryId && categoryNames.get(categoryId)) || 'Sin categoría',
            amount,
          }
        })}
      />
    </ActionForm>
  )
}
