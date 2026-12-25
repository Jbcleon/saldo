import Link from 'next/link'
import { civilDate } from '@/application/dates'
import { ActionForm } from '@/components/forms/action-form'
import { Section } from '@/components/ui/page-header'
import { Notice } from '@/components/ui/states'
import type { DetectionPage } from '@/contracts'
import { createDetectionStore } from '@/infrastructure/db/detections'
import { outlookEnabled } from '@/infrastructure/ingestion/mail/runtime'
import { authenticatedClient } from '../../_auth/server'
import { connectOutlook, disconnectOutlook, reviewOutlookDetections, syncOutlookNow } from './actions'
import { OutlookHistoryForm } from './history-form'
import { formatOutlookRevision, readOutlookStatus } from './status'

/** No muestra controles de una integración que el despliegue aún no ha habilitado. */
export async function OutlookConnection({ result }: { result?: string | undefined }) {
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
      <Notice title="Outlook no está disponible">No fue posible consultar la conexión. Inténtalo nuevamente.</Notice>
    )
  }
  const job = source?.job
  const needsReconnect = job?.error === 'unauthorized'

  return (
    <Section title="Outlook">
      <div className="max-w-2xl space-y-5">
        {result === 'error' ? (
          <Notice title="No se completó la conexión">Intenta conectar Outlook de nuevo.</Notice>
        ) : null}
        {connected ? (
          <>
            <div className="space-y-1">
              <p className="font-medium">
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
            {(detections?.counts.ready ?? 0) > 0 && !needsReconnect ? (
              <div className="space-y-3">
                <ActionForm
                  action={reviewOutlookDetections}
                  submitLabel="Preparar avisos recientes"
                  variant="secondary"
                  successDurationMs={7000}
                >
                  <p className="text-ink-soft text-sm">
                    Prepara los avisos posteriores al saldo inicial de una cuenta compatible. Los resultados aparecen en
                    Por confirmar.
                  </p>
                </ActionForm>
                <Link
                  href="/movimientos/historial-outlook"
                  className="inline-flex min-h-11 items-center text-brand text-sm underline underline-offset-4"
                >
                  Ver historial de Outlook
                </Link>
              </div>
            ) : null}
            {!needsReconnect ? (
              <details className="border-rule border-t pt-3">
                <summary className="disclosure-trigger">Opciones de Outlook</summary>
                <div className="mt-4 space-y-5">
                  {job ? (
                    <details>
                      <summary className="disclosure-trigger">Cambiar carpeta y fechas</summary>
                      <div className="mt-4">
                        <OutlookHistoryForm today={civilDate(new Date())} />
                      </div>
                    </details>
                  ) : null}
                  {detections ? (
                    <div className="space-y-2 text-ink-soft text-sm">
                      <p>
                        {detections.counts.ready} avisos · {detections.counts.document} cartolas ·{' '}
                        {detections.counts.unrecognized} correos no reconocidos · {detections.counts.untrusted} sin
                        autenticidad acreditada
                      </p>
                      {detections.counts.document ? (
                        <p>Para cargar una cartola, descárgala de Outlook y usa Importar documento.</p>
                      ) : null}
                    </div>
                  ) : source?.enabled && job ? (
                    <p className="field-hint">El recuento de correos no está disponible en este momento.</p>
                  ) : null}
                  <ActionForm action={disconnectOutlook} submitLabel="Desconectar Outlook" variant="secondary">
                    <p className="text-ink-soft text-sm">
                      Acceso de solo lectura. Al desconectar se conservan los movimientos confirmados.
                    </p>
                  </ActionForm>
                </div>
              </details>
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
    </Section>
  )
}
