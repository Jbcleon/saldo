import type { Metadata } from 'next'
import Link from 'next/link'
import { MovementFilters } from '@/components/movements/movement-filters'
import { MovementList } from '@/components/movements/movement-list'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { type MovementQuery, MovementQuerySchema } from '@/contracts'
import { first, getMode, getReader, type SearchParams } from '../_data/reader'

export const metadata: Metadata = { title: 'Movimientos' }

const FILTERS = ['accountId', 'status', 'from', 'to', 'search', 'cursor'] as const
const PAGE_SIZE = 15

/** Un parámetro inválido en la URL se ignora; los demás filtros se respetan. */
function parseQuery(params: Record<string, string | string[] | undefined>): MovementQuery {
  const query: Record<string, unknown> = { limit: PAGE_SIZE }
  for (const key of FILTERS) {
    const parsed = MovementQuerySchema.shape[key].safeParse(first(params[key]) || null)
    query[key] = parsed.success ? parsed.data : null
  }
  return MovementQuerySchema.parse(query)
}

export default async function MovementsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const reader = getReader(params)
  const query = parseQuery(params)
  const local = getMode() === 'local'
  const [page, accounts] = await Promise.all([reader.movements(query), reader.accounts()])

  if (!page.ok || !accounts.ok) {
    return (
      <>
        <PageHeader title="Movimientos" />
        <LoadError />
      </>
    )
  }

  const filtered = FILTERS.some((key) => key !== 'cursor' && query[key])
  const next = new URLSearchParams()
  for (const key of FILTERS) if (query[key]) next.set(key, query[key])
  const latest = new URLSearchParams(next)
  latest.delete('cursor')
  const latestHref = latest.size ? `/movimientos?${latest}` : '/movimientos'
  if (page.value.nextCursor) next.set('cursor', page.value.nextCursor)

  return (
    <>
      <PageHeader title="Movimientos" lead="Explora tu actividad y encuentra lo que necesitas revisar." />
      <MovementFilters key={next.toString()} query={query} accounts={accounts.value} filtered={filtered} />

      {query.status === 'needs_review' && page.value.items.length > 0 ? (
        <div className="pb-6">
          <Notice tone="warning" title="Estos movimientos necesitan tu revisión">
            {local ? (
              <Link href="/revision" className="text-brand underline underline-offset-4">
                Resolverlos en la cola de revisión
              </Link>
            ) : (
              'Todavía no se pueden confirmar ni corregir desde aquí. No cuentan en tus saldos.'
            )}
          </Notice>
        </div>
      ) : null}

      {page.value.items.length === 0 ? (
        <Notice title={filtered ? 'Ningún movimiento coincide' : 'Todavía no hay movimientos'}>
          {filtered
            ? 'Cambia o quita los filtros para ver otros resultados.'
            : 'Aparecerán aquí cuando registres o importes el primero.'}
        </Notice>
      ) : (
        <>
          <p className="mb-4 text-ink-soft text-sm">
            {page.value.items.length === 1
              ? '1 movimiento en esta página'
              : `${page.value.items.length} movimientos en esta página`}
          </p>
          <MovementList items={page.value.items} compact linked={local} />
        </>
      )}

      <nav aria-label="Páginas" className="flex flex-wrap gap-3 pt-6 empty:hidden">
        {query.cursor ? (
          <Link href={latestHref} className={buttonStyles()}>
            Volver a los más recientes
          </Link>
        ) : null}
        {page.value.nextCursor ? (
          <Link href={`/movimientos?${next}`} className={buttonStyles()}>
            Ver más antiguos
          </Link>
        ) : null}
      </nav>
    </>
  )
}
