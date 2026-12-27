import { FolderPlus, Tags } from 'lucide-react'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { Field, Select } from '@/components/forms/fields'
import { PageHeader } from '@/components/ui/page-header'
import { SectionPanel } from '@/components/ui/section-panel'
import { LoadError, Notice } from '@/components/ui/states'
import type { Category } from '@/contracts'
import { getSession } from '../../_data/reader'
import * as actions from '../../_forms/actions'

export const metadata: Metadata = { title: 'Categorías' }

function Row({ category }: { category: Category }) {
  return (
    <details className="filter-disclosure">
      <summary>
        {category.name}
        {category.archived ? ' (archivada)' : ''}
      </summary>
      <div className="mt-3 space-y-3">
        <ActionForm action={actions.renameCategory} submitLabel="Guardar nombre" variant="secondary">
          <input type="hidden" name="categoryId" value={category.id} />
          <Field label="Nombre" name="name" defaultValue={category.name} maxLength={120} required />
        </ActionForm>
        <ActionForm
          action={actions.archiveCategory}
          submitLabel={category.archived ? 'Reactivar' : 'Archivar'}
          variant="secondary"
        >
          <input type="hidden" name="categoryId" value={category.id} />
          <input type="hidden" name="archived" value={String(!category.archived)} />
        </ActionForm>
      </div>
    </details>
  )
}

export default async function CategoriesPage() {
  const session = getSession()
  if (!session) notFound()
  const categories = await session.categories.list()
  if (!categories.ok) {
    return (
      <>
        <PageHeader title="Categorías" />
        <LoadError />
      </>
    )
  }
  const roots = categories.value.filter((c) => c.parentId === null)
  return (
    <>
      <PageHeader title="Categorías" />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <SectionPanel title="Nueva categoría" icon={FolderPlus}>
          <ActionForm action={actions.createCategory} submitLabel="Crear categoría">
            <Field label="Nombre" name="name" maxLength={120} required />
            <Select label="Dentro de" name="parentId" hint="Opcional, para una subcategoría.">
              <option value="">Ninguna</option>
              {roots
                .filter((c) => !c.archived)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </Select>
          </ActionForm>
        </SectionPanel>
        <SectionPanel title="Tus categorías" icon={Tags}>
          {roots.length === 0 ? (
            <Notice title="Todavía no tienes categorías">Usa el formulario para crear la primera.</Notice>
          ) : (
            <ul>
              {roots.map((root) => (
                <li key={root.id}>
                  <Row category={root} />
                  <ul className="ml-6">
                    {categories.value
                      .filter((c) => c.parentId === root.id)
                      .map((child) => (
                        <li key={child.id}>
                          <Row category={child} />
                        </li>
                      ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </SectionPanel>
      </div>
    </>
  )
}
