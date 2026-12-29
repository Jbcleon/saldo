import { ListFilter, Mail } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/forms/action-form'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { fieldStyles } from '@/components/ui/form-field'
import { formatFullDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { PageHeader } from '@/components/ui/page-header'
import { SectionPanel } from '@/components/ui/section-panel'
import { LoadError, Notice } from '@/components/ui/states'
import { DetectionQuerySchema } from '@/contracts'
import { createDetectionStore } from '@/infrastructure/db/detections'
import { outlookEnabled } from '@/infrastructure/ingestion/mail/runtime'
import { authenticatedClient } from '../../_auth/server'
import { first, getSession, type SearchParams } from '../../_data/reader'
import { prepareSameDayOutlook } from '../../fuentes/outlook/actions'
import { type HistoryFilters, readHistory, validateFilters } from './read-history'

export const metadata: Metadata = { title: 'Historial de Outlook' }

export default async function OutlookHistory({ searchParams }: { searchParams: SearchParams }) {
  if (!outlookEnabled(process.env) || process.env.SALDO_MAIL_JOBS_ENABLED !== 'approved') notFound()

  const params = await searchParams
  const filters: HistoryFilters = {
    descripcion: first(params.descripcion)?.trim().slice(0, 120) ?? '',
    desde: first(params.desde) ?? '',
    hasta: first(params.hasta) ?? '',
    referencia: first(params.referencia)?.trim() ?? '',
    tipo: first(params.tipo) ?? '',
  }
  const problem = validateFilters(filters)
  const filtered = Object.values(filters).some(Boolean)
  const cursor = DetectionQuerySchema.shape.after.safeParse(first(params.cursor) ?? null)
  const after = cursor.success ? cursor.data : null
  const basis = problem ? null : await getSession()?.imports.basis()
  const page = problem
    ? null
    : await readHistory(createDetectionStore(authenticatedClient), after, filters, basis?.ok ? basis.value : undefined)

  const historyPath = '/movimientos/historial-outlook'
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value))
  const firstPage = query.size ? `${historyPath}?${query}` : historyPath
  const prior = (Array.isArray(params.anterior) ? params.anterior : params.anterior ? [params.anterior] : [])
    .filter((value) => value === 'inicio' || DetectionQuerySchema.shape.after.safeParse(value).success)
    .slice(-12)
  const previousPage = new URLSearchParams(query)
  const previousCursor = prior.at(-1)
  if (previousCursor && previousCursor !== 'inicio') previousPage.set('cursor', previousCursor)
  for (const item of prior.slice(0, -1)) previousPage.append('anterior', item)
  if (page?.ok && page.value.next) {
    query.set('cursor', page.value.next)
    for (const item of [...prior, after ?? 'inicio'].slice(-12)) query.append('anterior', item)
  }

  return (
    <>
      <PageHeader
        title="Historial de Outlook"
        lead="Consulta avisos reconocidos, incluidos los anteriores al saldo inicial. Aquí puedes ver su fecha e importe sin afectar tu saldo."
      >
        <Link href="/movimientos" className={buttonStyles()}>
          Volver a Movimientos
        </Link>
      </PageHeader>

      <p className="pb-4 text-ink-soft text-sm">
        Los avisos preparados pasan a{' '}
        <Link href="/automatizacion" className="text-brand underline underline-offset-4">
          Automatización
        </Link>
        . Al confirmarlos, aparecen en Movimientos.
      </p>

      <div className="space-y-6">
        <SectionPanel title="Filtrar historial" icon={ListFilter}>
          <form action={historyPath} className="@container space-y-4">
            <div className="grid grid-cols-1 gap-3 @[28rem]:grid-cols-2 @[65rem]:grid-cols-6">
              <label className="field min-w-0 @[28rem]:col-span-2">
                Descripción
                <input
                  type="search"
                  name="descripcion"
                  className={fieldStyles}
                  defaultValue={filters.descripcion}
                  maxLength={120}
                  autoComplete="off"
                />
              </label>
              <label className="field min-w-0">
                Desde
                <input type="date" name="desde" className={fieldStyles} defaultValue={filters.desde} />
              </label>
              <label className="field min-w-0">
                Hasta
                <input type="date" name="hasta" className={fieldStyles} defaultValue={filters.hasta} />
              </label>
              <label className="field min-w-0">
                Tipo
                <select name="tipo" className={fieldStyles} defaultValue={filters.tipo}>
                  <option value="">Todos</option>
                  <option value="abono">Abonos</option>
                  <option value="cargo">Cargos</option>
                </select>
              </label>
              <label className="field min-w-0">
                Referencia (últimos 4)
                <input
                  type="text"
                  name="referencia"
                  className={fieldStyles}
                  defaultValue={filters.referencia}
                  maxLength={4}
                  pattern="[A-Za-z0-9]{4}"
                  autoComplete="off"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="submit" className={buttonStyles({ variant: 'primary' })}>
                Aplicar filtros
              </button>
              {filtered ? (
                <Link href={historyPath} className={buttonStyles({ variant: 'quiet' })}>
                  Quitar filtros
                </Link>
              ) : null}
            </div>
          </form>
          {problem ? (
            <div className="mt-4">
              <Notice tone="warning" title="Revisa los filtros">
                {problem}
              </Notice>
            </div>
          ) : null}
        </SectionPanel>

        {page?.ok ? (
          <SectionPanel title="Avisos reconocidos" icon={Mail}>
            {page.value.matches.length ? (
              <ul className="divide-y divide-rule">
                {page.value.matches.map(({ id, reference, movement, prepare }) => (
                  <li key={id} className="flex flex-wrap items-start justify-between gap-x-5 gap-y-2 py-4">
                    <div className="min-w-0">
                      <p className="break-words font-medium">{movement.description}</p>
                      <p className="text-ink-soft text-sm">
                        {formatFullDay(movement.occurredOn)}
                        {reference ? `, referencia ••••${reference}` : ''}
                      </p>
                    </div>
                    <p>
                      <span aria-hidden="true">{movement.direction === 'out' ? '−' : '+'}</span>
                      <span className="sr-only">{movement.direction === 'out' ? 'Cargo ' : 'Abono '}</span>
                      <Amount value={movement.amount} />
                    </p>
                    {prepare ? (
                      <div className="basis-full">
                        <DetailDialog
                          title="Preparar aviso del día de apertura"
                          trigger="Preparar este aviso"
                          className={buttonStyles({ variant: 'secondary' })}
                        >
                          <ActionForm action={prepareSameDayOutlook} submitLabel="Enviar a Por confirmar">
                            <input type="hidden" name="detectionId" value={prepare.id} />
                            <input type="hidden" name="after" value={prepare.after ?? ''} />
                            <label className="check-row field-wide">
                              <input type="checkbox" name="confirm" value="yes" required />
                              Este movimiento ocurrió después de registrar el saldo inicial y no está incluido en él.
                            </label>
                          </ActionForm>
                        </DetailDialog>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <Notice
                title={
                  page.value.canContinue || (filtered && after)
                    ? 'Sin coincidencias en este tramo'
                    : filtered
                      ? 'No encontramos coincidencias'
                      : 'Sin avisos en esta página'
                }
              >
                {page.value.canContinue
                  ? 'Quedan avisos por revisar. Puedes continuar con los mismos filtros.'
                  : filtered
                    ? 'Prueba con otros filtros.'
                    : 'Los avisos reconocidos de Outlook aparecerán aquí.'}
              </Notice>
            )}
            <nav aria-label="Páginas del historial" className="flex flex-wrap gap-3 pt-6 empty:hidden">
              {after && previousCursor ? (
                <Link
                  href={previousPage.size ? `${historyPath}?${previousPage}` : historyPath}
                  prefetch={false}
                  className={buttonStyles()}
                >
                  Página anterior
                </Link>
              ) : null}
              {after && previousCursor !== 'inicio' ? (
                <Link href={firstPage} prefetch={false} className={buttonStyles()}>
                  Volver a la primera página
                </Link>
              ) : null}
              {page.value.next ? (
                <Link href={`${historyPath}?${query}`} prefetch={false} className={buttonStyles()}>
                  {page.value.canContinue ? 'Seguir buscando' : 'Siguiente página'}
                </Link>
              ) : null}
            </nav>
          </SectionPanel>
        ) : page ? (
          <LoadError />
        ) : null}
      </div>
    </>
  )
}
