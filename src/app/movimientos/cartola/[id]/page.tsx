import { Tags } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { Select } from '@/components/forms/fields'
import { categoryLabel } from '@/components/forms/operation-form'
import { buttonStyles } from '@/components/ui/button'
import { formatFullDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { PageHeader } from '@/components/ui/page-header'
import { SectionPanel } from '@/components/ui/section-panel'
import { LoadError } from '@/components/ui/states'
import { StatementExpenseQuerySchema } from '@/contracts'
import { getSession } from '../../../_data/reader'
import { classifyStatementExpense } from '../../../_forms/actions'

import { movementReturn } from '../../return-to'

export const metadata: Metadata = { title: 'Gasto de cartola' }

export default async function StatementExpensePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ volver?: string }>
}) {
  const back = movementReturn((await searchParams).volver)
  const session = getSession()
  const parsed = StatementExpenseQuerySchema.safeParse({ statementId: (await params).id })
  if (!session?.reader.statementExpense || !parsed.success) notFound()
  const [expense, categories] = await Promise.all([
    session.reader.statementExpense(parsed.data.statementId),
    session.categories.list(),
  ])
  if (!expense.ok || !categories.ok) return <LoadError />
  if (!expense.value) notFound()
  const item = expense.value
  const available = categories.value.filter((category) => !category.archived || category.id === item.categoryId)
  return (
    <>
      <PageHeader title={item.description} lead={`Cartola histórica de ${item.account}, ${formatFullDay(item.date)}`}>
        <Link href={back.href} className={buttonStyles()}>
          {back.label}
        </Link>
      </PageHeader>
      <p className="mb-6 font-semibold text-xl">
        <Amount value={item.amount} sign />
      </p>
      <SectionPanel title="Categoría del gasto" icon={Tags}>
        <Link
          href={`/configuracion/categorias?${new URLSearchParams({ desde: `cartola/${item.id}`, volver: back.href })}`}
          className={buttonStyles({ variant: 'quiet' })}
        >
          Administrar categorías
        </Link>
        {available.length ? (
          <ActionForm action={classifyStatementExpense} submitLabel="Guardar categoría">
            <input type="hidden" name="statementId" value={item.id} />
            <input type="hidden" name="version" value={item.version} />
            <Select label="Categoría" name="categoryId" defaultValue={item.categoryId ?? ''}>
              <option value="">Sin categoría</option>
              {available.map((category) => (
                <option key={category.id} value={category.id}>
                  {categoryLabel(category, categories.value)}
                </option>
              ))}
            </Select>
          </ActionForm>
        ) : (
          <p className="mt-2 text-ink-soft text-sm">Crea una categoría para clasificar este gasto.</p>
        )}
      </SectionPanel>
    </>
  )
}
