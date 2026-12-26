import { History, List } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { flowOf, flowValue } from '@/components/movements/flow'
import { MovementFilters } from '@/components/movements/movement-filters'
import { MovementList } from '@/components/movements/movement-list'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { type MovementQuery, MovementQuerySchema } from '@/contracts'
import { outlookEnabled } from '@/infrastructure/ingestion/mail/runtime'
import { first, getMode, getReader, type SearchParams } from '../_data/reader'
import { readMovementPage } from './read-page'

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
  const flow = flowOf(first(params.flujo))
  const mode = getMode()
  const local = mode !== 'demo'
  const showOutlook =
    mode === 'private' && outlookEnabled(process.env) && process.env.SALDO_MAIL_JOBS_ENABLED === 'approved'
  const [page, accounts] = await Promise.all([readMovementPage(query, flow, reader), reader.accounts()])

  if (!page.ok || !accounts.ok) {
    return (
      <>
        <PageHeader title="Movimientos" />
        <LoadError />
      </>
    )
  }

  const filtered = flow !== 'all' || FILTERS.some((key) => key !== 'cursor' && query[key])
  const next = new URLSearchParams()
  for (const key of FILTERS) if (query[key]) next.set(key, query[key])
  if (flow !== 'all') next.set('flujo', flowValue(flow))
  const latest = new URLSearchParams(next)
  latest.delete('cursor')
  const latestHref = latest.size ? `/movimientos?${latest}` : '/movimientos'
  if (page.value.nextCursor) next.set('cursor', page.value.nextCursor)

  return (
    <>
      <PageHeader title="Movimientos">
        {local ? (
          <div className="flex flex-wrap items-center gap-2">
            {showOutlook ? (
              <Link href="/movimientos/historial-outlook" className={buttonStyles({ variant: 'quiet' })}>
                <History aria-hidden="true" className="size-4" />
                Historial de Outlook
              </Link>
            ) : null}
            <Link href="/registrar" className={buttonStyles({ variant: 'primary' })}>
              Agregar movimiento
            </Link>
          </div>
        ) : null}
      </PageHeader>
      <MovementFilters key={next.toString()} query={query} flow={flow} accounts={accounts.value} filtered={filtered} />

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
        <Notice
          title={
            page.value.nextCursor
              ? 'Sin resultados en este tramo'
              : filtered
                ? 'Ningún movimiento coincide'
                : 'Todavía no hay movimientos'
          }
        >
          {filtered
            ? 'Cambia o quita los filtros para ver otros resultados.'
            : 'Aparecerán aquí cuando registres o importes el primero.'}
        </Notice>
      ) : (
        <div className="rounded-xl border border-rule bg-surface">
          <div className="flex items-center gap-3 rounded-t-xl border-rule border-b bg-paper px-4 py-3.5 sm:px-5">
            <List aria-hidden="true" className="size-5 shrink-0 text-brand" />
            <p className="font-medium text-sm">
              {page.value.items.length === 1
                ? '1 movimiento en esta página'
                : `${page.value.items.length} movimientos en esta página`}
            </p>
          </div>
          <div className="p-4 sm:p-5">
            <MovementList items={page.value.items} compact linked={local} />
          </div>
        </div>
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
