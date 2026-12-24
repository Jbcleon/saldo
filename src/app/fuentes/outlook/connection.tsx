import { civilDate } from '@/application/dates'
import { ActionForm } from '@/components/forms/action-form'
import { Section } from '@/components/ui/page-header'
import { Notice } from '@/components/ui/states'
import type { DetectionPage } from '@/contracts'
import { createDetectionStore } from '@/infrastructure/db/detections'
import { PostgresMailSources } from '@/infrastructure/ingestion/mail/jobs'
import { outlookEnabled, withOutlookStore } from '@/infrastructure/ingestion/mail/runtime'
import { verifiedMailSession } from '@/infrastructure/ingestion/mail/session'
import { authenticatedClient } from '../../_auth/server'
import { connectOutlook, disconnectOutlook, reviewOutlookDetections, syncOutlookNow } from './actions'
import { OutlookHistoryForm } from './history-form'

/** No muestra controles de una integración que el despliegue aún no ha habilitado. */
export async function OutlookConnection({ result }: { result?: string | undefined }) {
  if (!outlookEnabled(process.env)) return null
  const client = await authenticatedClient()
  let connected: boolean
  let source: Awaited<ReturnType<PostgresMailSources['status']>> | null = null
  let detections: DetectionPage | null = null
  try {
    const session = await verifiedMailSession(client)
    const connection = await withOutlookStore(process.env, session, async (store, _config, db) => {
      const { connected } = await store.status()
      const source =
        connected && process.env.SALDO_MAIL_JOBS_ENABLED === 'approved'
          ? await new PostgresMailSources(db, session).status().catch(() => null)
          : null
      return { connected, source }
    })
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
  return (
    <Section title="Outlook">
      <div className="max-w-2xl space-y-4 pb-6">
        {result === 'error' ? (
          <Notice title="No se completó la conexión">
            Vuelve a conectar Outlook desde aquí. No se importaron movimientos.
          </Notice>
        ) : null}
        {source?.enabled ? (
          <div className="space-y-4 border-rule border-b pb-4">
            {source.job ? (
              <>
                <p>
                  {source.job.running
                    ? 'Revisión en curso'
                    : source.job.phase === 'history'
                      ? 'Histórico en proceso'
                      : 'Sincronización incremental'}{' '}
                  · {source.job.detected} detectados
                </p>
                {source.job.lastSyncedAt ? (
                  <p className="field-hint">
                    Última revisión:{' '}
                    {new Intl.DateTimeFormat('es-CL', {
                      timeZone: 'America/Santiago',
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }).format(new Date(source.job.lastSyncedAt))}
                  </p>
                ) : null}
                {source.job.error === 'unauthorized' ? (
                  <Notice title="Vuelve a conectar Outlook">
                    Desconecta y concede acceso nuevamente para continuar.
                  </Notice>
                ) : (
                  <>
                    {source.job.error ? (
                      <Notice title="La última revisión falló">Saldo reintentará automáticamente.</Notice>
                    ) : null}
                    <ActionForm action={syncOutlookNow} submitLabel="Revisar ahora" variant="secondary" />
                  </>
                )}
              </>
            ) : null}
            {source.job?.error !== 'unauthorized' ? (
              <details open={!source.job}>
                <summary className="disclosure-trigger">Elegir carpeta y periodo</summary>
                <OutlookHistoryForm today={civilDate(new Date())} />
              </details>
            ) : null}
            {detections ? (
              <div className="space-y-3">
                <p className="text-ink-soft text-sm">
                  {detections.counts.ready} avisos de movimientos · {detections.counts.document} cartolas ·{' '}
                  {detections.counts.unrecognized} no reconocidas · {detections.counts.untrusted} sin autenticidad
                  acreditada
                </p>
                {detections.counts.ready ? (
                  <ActionForm
                    action={reviewOutlookDetections}
                    submitLabel="Preparar movimientos recientes"
                    variant="secondary"
                  />
                ) : null}
                {detections.counts.ready ? (
                  <p className="field-hint">
                    Saldo prepara en bloque los avisos posteriores al saldo inicial de una cuenta compatible.
                  </p>
                ) : null}
                {detections.counts.document ? (
                  <p className="field-hint">
                    Descarga las cartolas desde Outlook y cárgalas con el importador de documentos.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="field-hint">Las detecciones no están disponibles en este momento.</p>
            )}
          </div>
        ) : connected ? (
          <p className="field-hint">La importación aún no está disponible.</p>
        ) : null}
        {connected ? (
          <ActionForm action={disconnectOutlook} submitLabel="Desconectar Outlook" variant="secondary">
            <p>Outlook conectado con acceso de solo lectura.</p>
            <p className="text-ink-soft">
              Al desconectar, Saldo elimina la autorización guardada. Los movimientos ya confirmados se conservan.
            </p>
          </ActionForm>
        ) : (
          <ActionForm action={connectOutlook} submitLabel="Conectar Outlook">
            <p>Conecta tu cuenta personal de Microsoft para importar notificaciones bancarias.</p>
            <p className="text-ink-soft">
              Microsoft permite leer todo el buzón. Saldo limita el procesamiento a la carpeta seleccionada y no puede
              enviar, modificar ni eliminar correos.
            </p>
          </ActionForm>
        )}
      </div>
    </Section>
  )
}
