import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { BATCH_SIZE, readyPurchases } from '@/application/ingestion/batch-review'
import { readImports } from '@/application/ingestion/review'
import { ActionForm } from '@/components/forms/action-form'
import { buttonStyles } from '@/components/ui/button'
import { formatFullDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import type { ImportBasis, ImportProposal } from '@/contracts'
import { getSession } from '../../_data/reader'
import { confirmBatch } from './actions'
import { reviewKey } from './review-key'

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
      <fieldset className="field-wide divide-y divide-rule">
        <legend className="mb-2 text-ink-soft text-sm">Selecciona las compras que quieres registrar.</legend>
        {purchases.map((purchase) => {
          const { accountId, occurredOn, description, amount } = purchase.operation
          const categoryId = purchase.splits[0]?.categoryId
          const category = categoryId ? categoryNames.get(categoryId) : 'Sin categoría'
          return (
            <label className="check-row flex-wrap justify-between gap-x-4 gap-y-2 py-3" key={purchase.recordId}>
              <span className="flex items-start gap-3">
                <input type="checkbox" name="selection" value={reviewKey(purchase)} defaultChecked />
                <span className="min-w-0">
                  <span className="block break-words font-medium">{description}</span>
                  <span className="text-ink-soft text-sm">
                    {[formatFullDay(occurredOn), accountNames.get(accountId), category].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </span>
              <Amount value={{ ...amount, minor: `-${amount.minor}` }} />
            </label>
          )
        })}
      </fieldset>
      <label className="check-row field-wide">
        <input type="checkbox" name="confirm" value="yes" required />
        Revisé las compras seleccionadas y quiero registrarlas en las cuentas indicadas.
      </label>
    </ActionForm>
  )
}
