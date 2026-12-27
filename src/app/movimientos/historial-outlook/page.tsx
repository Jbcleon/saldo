import { Mail } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { buttonStyles } from '@/components/ui/button'
import { formatFullDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { PageHeader } from '@/components/ui/page-header'
import { SectionPanel } from '@/components/ui/section-panel'
import { LoadError, Notice } from '@/components/ui/states'
import { DetectionQuerySchema } from '@/contracts'
import { createDetectionStore } from '@/infrastructure/db/detections'
import { outlookEnabled } from '@/infrastructure/ingestion/mail/runtime'
import { authenticatedClient } from '../../_auth/server'
import { first, type SearchParams } from '../../_data/reader'

export const metadata: Metadata = { title: 'Historial de Outlook' }

export default async function OutlookHistory({ searchParams }: { searchParams: SearchParams }) {
  if (!outlookEnabled(process.env) || process.env.SALDO_MAIL_JOBS_ENABLED !== 'approved') notFound()

  const cursor = DetectionQuerySchema.shape.after.safeParse(first((await searchParams).cursor) ?? null)
  const after = cursor.success ? cursor.data : null
  const page = await createDetectionStore(authenticatedClient).read({ after, kind: 'ready' })
  const movements = page.ok
    ? page.value.records.flatMap(
        ({ id, request }) =>
          request?.sections.flatMap(({ account, records }) =>
            records.flatMap(({ key, content }) =>
              content.type === 'movement' ? [{ id: `${id}-${key}`, account, movement: content.movement }] : [],
            ),
          ) ?? [],
      )
    : []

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

      {page.ok ? (
        <SectionPanel title="Avisos reconocidos" icon={Mail}>
          {movements.length ? (
            <ul className="divide-y divide-rule">
              {movements.map(({ id, account, movement }) => (
                <li key={id} className="flex flex-wrap items-start justify-between gap-x-5 gap-y-2 py-4">
                  <div className="min-w-0">
                    <p className="break-words font-medium">{movement.description}</p>
                    <p className="text-ink-soft text-sm">
                      {formatFullDay(movement.occurredOn)}
                      {account.ref ? ` · Referencia ••••${account.ref.slice(-4)}` : ''}
                    </p>
                  </div>
                  <p>
                    <span aria-hidden="true">{movement.direction === 'out' ? '−' : '+'}</span>
                    <span className="sr-only">{movement.direction === 'out' ? 'Cargo ' : 'Abono '}</span>
                    <Amount value={movement.amount} />
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <Notice title="Sin avisos en esta página">Los avisos reconocidos de Outlook aparecerán aquí.</Notice>
          )}
          <nav aria-label="Páginas del historial" className="flex flex-wrap gap-3 pt-6 empty:hidden">
            {after ? (
              <Link href="/movimientos/historial-outlook" className={buttonStyles()}>
                Volver a la primera página
              </Link>
            ) : null}
            {page.value.next ? (
              <Link href={`/movimientos/historial-outlook?cursor=${page.value.next}`} className={buttonStyles()}>
                Siguiente página
              </Link>
            ) : null}
          </nav>
        </SectionPanel>
      ) : (
        <LoadError />
      )}
    </>
  )
}
