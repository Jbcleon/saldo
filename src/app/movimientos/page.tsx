import { SlidersHorizontal } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { MovementList } from '@/components/movements/movement-list'
import { STATUS_LABEL } from '@/components/movements/status'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { MOVEMENT_STATUSES, type MovementQuery, MovementQuerySchema } from '@/contracts'
import { first, getReader, type SearchParams } from '../_data/reader'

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

const field = 'min-h-11 w-full min-w-0 rounded-lg border border-rule-strong bg-surface px-3 text-base text-ink'

export default async function MovementsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const reader = getReader(params)
  const query = parseQuery(params)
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
  const narrowed = Boolean(query.accountId || query.status || query.from || query.to)
  const next = new URLSearchParams()
  for (const key of FILTERS) if (query[key]) next.set(key, query[key])
  if (page.value.nextCursor) next.set('cursor', page.value.nextCursor)

  return (
    <>
      <PageHeader title="Movimientos" />
      <search className="block pb-8">
        {/* La clave vuelve a montar el formulario para que muestre los filtros de la URL. */}
        <form key={next.toString()} action="/movimientos" className="space-y-3">
          <div className="flex items-end gap-3">
            <label className="min-w-0 max-w-md flex-1 text-sm">
              Buscar
              <input
                type="search"
                name="search"
                defaultValue={query.search ?? ''}
                maxLength={120}
                autoComplete="off"
                placeholder="Comercio o categoría…"
                className={field}
              />
            </label>
            <button type="submit" className={buttonStyles({ variant: 'primary' })}>
              Filtrar
            </button>
          </div>
          {/* Cerrados por defecto para que los movimientos queden a la vista en el teléfono. */}
          <details open={narrowed}>
            <summary className="flex min-h-11 w-fit cursor-pointer items-center gap-2 rounded-lg font-medium text-brand text-sm">
              <SlidersHorizontal aria-hidden="true" className="size-4" />
              Cuenta, estado y fechas
            </summary>
            <div className="grid grid-cols-2 gap-3 pt-2 lg:grid-cols-4">
              <label className="col-span-2 text-sm sm:col-span-1">
                Cuenta
                <select name="accountId" defaultValue={query.accountId ?? ''} className={field}>
                  <option value="">Todas</option>
                  {accounts.value.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="col-span-2 text-sm sm:col-span-1">
                Estado
                <select name="status" defaultValue={query.status ?? ''} className={field}>
                  <option value="">Todos</option>
                  {MOVEMENT_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {STATUS_LABEL[status]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="min-w-0 text-sm">
                Desde
                <input type="date" name="from" defaultValue={query.from ?? ''} className={field} />
              </label>
              <label className="min-w-0 text-sm">
                Hasta
                <input type="date" name="to" defaultValue={query.to ?? ''} className={field} />
              </label>
            </div>
          </details>
          {filtered ? (
            <Link href="/movimientos" className={buttonStyles({ variant: 'quiet' })}>
              Quitar filtros
            </Link>
          ) : null}
        </form>
      </search>

      {query.status === 'needs_review' && page.value.items.length > 0 ? (
        <div className="pb-6">
          <Notice tone="warning" title="Estos movimientos necesitan tu revisión">
            Todavía no se pueden confirmar ni corregir desde aquí. No cuentan en tus saldos.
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
        <MovementList items={page.value.items} />
      )}

      <nav aria-label="Páginas" className="flex flex-wrap gap-3 pt-6 empty:hidden">
        {query.cursor ? (
          <Link href="/movimientos" className={buttonStyles()}>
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
