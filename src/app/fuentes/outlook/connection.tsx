import { ChevronRight, Mail, Settings2 } from 'lucide-react'
import Link from 'next/link'
import { civilDate } from '@/application/dates'
import { ActionForm } from '@/components/forms/action-form'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { Notice } from '@/components/ui/states'
import type { DetectionPage } from '@/contracts'
import { createDetectionStore } from '@/infrastructure/db/detections'
import { outlookEnabled } from '@/infrastructure/ingestion/mail/runtime'
import { authenticatedClient } from '../../_auth/server'
import { connectOutlook, disconnectOutlook, reviewOutlookDetections, syncOutlookNow } from './actions'
import { OutlookFlow } from './flow'
import { OutlookHistoryForm } from './history-form'
import { formatOutlookRevision, readOutlookStatus } from './status'

/** No muestra controles de una integración que el despliegue aún no ha habilitado. */
export async function OutlookConnection({ result, pending }: { result?: string | undefined; pending: number | null }) {
  if (!outlookEnabled(process.env)) return null
  const client = await authenticatedClient()
  let connected: boolean
  let source: Awaited<ReturnType<typeof readOutlookStatus>>['source']
  let detections: DetectionPage | null = null
  try {
    const connection = await readOutlookStatus(client)
    connected = connection.connected
    source = connection.source
    if (source?.enabled) {
      const page = await createDetectionStore(client).read({ after: null, kind: 'all' })
      if (page.ok) detections = page.value
    }
  } catch {
    return (
      <>
        <OutlookFlow sourceStatus="Conexión no disponible" sourceWarning recognized={null} pending={pending} />
        <div className="automation-source">
          <Notice title="Outlook no está disponible">
            No fue posible consultar la conexión. Inténtalo nuevamente.
          </Notice>
        </div>
      </>
    )
  }
  const job = source?.job
  const needsReconnect = job?.error === 'unauthorized'
  const sourceStatus = !connected
    ? 'Por conectar'
    : needsReconnect
      ? 'Requiere autorización'
      : job?.error
        ? 'Revisión con error'
        : job?.running
          ? 'En curso'
          : job?.phase === 'history'
            ? 'Historial en proceso'
            : job?.lastSyncedAt
              ? 'Revisión automática activa'
              : source?.enabled
                ? job
                  ? 'Primera revisión pendiente'
                  : 'Falta elegir carpeta'
                : 'Importación no disponible'

  return (
    <>
      <OutlookFlow
        sourceStatus={sourceStatus}
        sourceWarning={!!job?.error}
        recognized={detections?.counts.ready ?? null}
        pending={pending}
      />
      <section
        aria-labelledby="automation-outlook"
        className="automation-source min-w-0 overflow-hidden rounded-xl border border-rule bg-surface"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 border-rule border-b bg-paper p-4 sm:p-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-tint text-brand">
              <Mail aria-hidden="true" className="size-5" />
            </span>
            <h2 id="automation-outlook" className="font-medium text-lg">
              Outlook
            </h2>
          </div>
          {connected && !needsReconnect ? (
            <DetailDialog
              title="Configuración de Outlook"
              className={buttonStyles({ variant: 'secondary' })}
              trigger={
                <>
                  <Settings2 aria-hidden="true" className="size-4 shrink-0" /> Configurar Outlook
                </>
              }
            >
              <div className="space-y-5">
                {job ? (
                  <details>
                    <summary className="disclosure-trigger">Cambiar carpeta y fechas</summary>
                    <div className="mt-4">
                      <OutlookHistoryForm today={civilDate(new Date())} />
                    </div>
                  </details>
                ) : null}
                <ActionForm action={disconnectOutlook} submitLabel="Desconectar Outlook" variant="secondary">
                  <p className="text-ink-soft text-sm">
                    Acceso de solo lectura. Al desconectar se conservan los movimientos confirmados.
                  </p>
                </ActionForm>
              </div>
            </DetailDialog>
          ) : null}
        </div>
        <div className="space-y-6 p-4 sm:p-6">
          {result === 'error' ? (
            <Notice title="No se completó la conexión">Intenta conectar Outlook de nuevo.</Notice>
          ) : null}
          {connected ? (
            <>
              <div className="space-y-1">
                <p className={needsReconnect ? 'font-medium text-negative' : 'font-medium text-brand'}>
                  {needsReconnect
                    ? 'Outlook necesita autorización'
                    : job?.phase === 'history'
                      ? 'Historial en curso'
                      : job?.running
                        ? 'Sincronizando Outlook'
                        : 'Outlook conectado'}
                </p>
                {job?.lastSyncedAt ? (
                  <p className="field-hint">Última revisión: {formatOutlookRevision(job.lastSyncedAt)}</p>
                ) : null}
              </div>
              {needsReconnect ? (
                <ActionForm action={disconnectOutlook} submitLabel="Desconectar para volver a conectar">
                  <p className="text-sm">Luego vuelve a conectar Outlook para recuperar el acceso.</p>
                </ActionForm>
              ) : source?.enabled ? (
                job ? (
                  <>
                    {job.error ? (
                      <p className="text-sm">La última revisión falló. Saldo reintentará automáticamente.</p>
                    ) : null}
                    <ActionForm action={syncOutlookNow} submitLabel="Sincronizar ahora" successDurationMs={6000}>
                      <p className="text-ink-soft text-sm">La revisión del correo es automática.</p>
                    </ActionForm>
                  </>
                ) : (
                  <div className="space-y-3">
                    <p className="text-ink-soft text-sm">
                      Elige la carpeta y las fechas de los correos que quieres revisar.
                    </p>
                    <OutlookHistoryForm today={civilDate(new Date())} />
                  </div>
                )
              ) : (
                <p className="field-hint">La importación aún no está disponible.</p>
              )}
              {detections && !needsReconnect ? (
                <div className="space-y-4">
                  <h3 className="font-medium">Correos detectados</h3>
                  <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {(
                      [
                        ['Avisos bancarios', detections.counts.ready],
                        ['Cartolas', detections.counts.document],
                        ['Sin reconocer', detections.counts.unrecognized],
                        ['Sin verificar', detections.counts.untrusted],
                      ] as const
                    ).map(([label, count]) => (
                      <div key={label} className="min-w-0 rounded-lg bg-paper p-3">
                        <dt className="break-words text-ink-soft text-xs">{label}</dt>
                        <dd className="mt-1 font-medium text-xl tabular-nums">{count.toLocaleString('es-CL')}</dd>
                      </div>
                    ))}
                  </dl>
                  {detections.counts.ready > 0 ? (
                    <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                      <ActionForm
                        action={reviewOutlookDetections}
                        submitLabel="Preparar avisos recientes"
                        variant="secondary"
                        successDurationMs={7000}
                      />
                      <Link href="/movimientos/historial-outlook" className={buttonStyles({ variant: 'quiet' })}>
                        Ver historial <ChevronRight aria-hidden="true" className="size-4" />
                      </Link>
                    </div>
                  ) : null}
                </div>
              ) : source?.enabled && job && !needsReconnect ? (
                <p className="field-hint">El recuento de correos no está disponible en este momento.</p>
              ) : null}
            </>
          ) : (
            <ActionForm action={connectOutlook} submitLabel="Conectar Outlook">
              <p>Conecta tu cuenta personal de Microsoft para revisar avisos bancarios.</p>
              <p className="text-ink-soft text-sm">
                Microsoft concede acceso de lectura al buzón. Saldo procesa solo la carpeta que elijas.
              </p>
            </ActionForm>
          )}
        </div>
      </section>
    </>
  )
}
