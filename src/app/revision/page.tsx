import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field } from '@/components/forms/fields'
import { REVIEW_LABEL, REVIEW_TYPE_LABEL } from '@/components/forms/review-labels'
import { buttonStyles } from '@/components/ui/button'
import { formatFullDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { type Money, type ReviewItem, ReviewQuerySchema, reviewReasonOf } from '@/contracts'
import { first, getSession, type SearchParams } from '../_data/reader'
import * as actions from '../_forms/actions'

export const metadata: Metadata = { title: 'Por revisar' }

function Item({ item }: { item: ReviewItem }) {
  const { operation } = item
  const amounts = 'amountOut' in operation ? [operation.amountOut, operation.amountIn] : [operation.amount]
  return (
    <li className="py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="min-w-0 break-words font-medium">{operation.description}</h2>
        <Amount value={amounts[0] as Money} className="font-semibold text-lg" />
      </div>
      <p className="mt-1 text-ink-soft text-sm">
        {REVIEW_TYPE_LABEL[operation.type]} del {formatFullDay(operation.occurredOn)}, {item.accountName}
        {item.counterAccountName ? ` con ${item.counterAccountName}` : ''}.
      </p>
      <p className="mt-2 text-sm">{REVIEW_LABEL[reviewReasonOf(item.reason)]}</p>
      <div className="mt-3 flex flex-wrap items-start gap-x-8 gap-y-3">
        <ActionForm action={actions.confirmReview} submitLabel="Volver a intentar confirmarlo">
          <input type="hidden" name="reviewId" value={item.id} />
          {amounts.some((value) => value.unit !== 'CLP') ? (
            <AmountField label="Tasa en pesos" name="rate" hint="Opcional. Solo si tienes la tasa real." />
          ) : null}
        </ActionForm>
        <details className="filter-disclosure mt-0 min-w-0">
          <summary>Descartar</summary>
          <ActionForm
            action={actions.dismissReview}
            submitLabel="Descartar definitivamente"
            variant="secondary"
            className="mt-3"
          >
            <input type="hidden" name="reviewId" value={item.id} />
            <Field label="Nota" name="note" maxLength={120} hint="Opcional." />
          </ActionForm>
        </details>
      </div>
    </li>
  )
}

export default async function ReviewPage({ searchParams }: { searchParams: SearchParams }) {
  const session = getSession()
  if (!session) notFound()
  const cursor = ReviewQuerySchema.shape.cursor.safeParse(first((await searchParams).cursor) || null)
  const page = await session.reviews.list({ cursor: cursor.success ? cursor.data : null, limit: 20 })
  const grouped = new Map<ReturnType<typeof reviewReasonOf>, ReviewItem[]>()
  for (const item of page.ok ? page.value.items : []) {
    const reason = reviewReasonOf(item.reason)
    const group = grouped.get(reason)
    if (group) group.push(item)
    else grouped.set(reason, [item])
  }
  return (
    <>
      <PageHeader
        title="Por revisar"
        lead="Estas operaciones esperan información para incorporarse a tus saldos. Los avisos de fuentes se revisan en Automatización."
      />
      {!page.ok ? (
        <LoadError />
      ) : page.value.items.length === 0 ? (
        <Notice title="No hay nada por revisar">Lo que no se pueda confirmar por falta de datos aparecerá aquí.</Notice>
      ) : (
        <>
          {[...grouped].map(([reason, items]) => (
            <section key={reason} className="mb-6">
              <h2 className="font-medium">{REVIEW_LABEL[reason]}</h2>
              <ul className="mt-2 divide-y divide-rule border-rule border-y">
                {items.map((item) => (
                  <Item key={item.id} item={item} />
                ))}
              </ul>
            </section>
          ))}
          {page.value.nextCursor ? (
            <Link
              href={`/revision?cursor=${encodeURIComponent(page.value.nextCursor)}`}
              className={`${buttonStyles()} mt-6`}
            >
              Ver más antiguos
            </Link>
          ) : null}
        </>
      )}
    </>
  )
}
