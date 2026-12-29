import { ChevronRight, Settings2 } from 'lucide-react'
import Link from 'next/link'
import { civilDate } from '@/application/dates'
import { ActionForm } from '@/components/forms/action-form'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { Notice } from '@/components/ui/states'
import { outlookEnabled } from '@/infrastructure/ingestion/mail/runtime'
import { authenticatedClient } from '../../_auth/server'
import { connectOutlook, disconnectOutlook } from './actions'
import { OutlookFlow } from './flow'
import { OutlookHistoryForm } from './history-form'
import { OutlookPanel } from './panel'
import { formatOutlookRevision, readOutlookStatus } from './status'
import { OutlookSync } from './sync'

/** No muestra controles de una integración que el despliegue aún no ha habilitado. */
export async function OutlookConnection({ result, pending }: { result?: string | undefined; pending: number | null }) {
  if (!outlookEnabled(process.env)) return null
  const client = await authenticatedClient()
  let connected: boolean
  let source: Awaited<ReturnType<typeof readOutlookStatus>>['source']
  try {
    const connection = await readOutlookStatus(client)
    connected = connection.connected
    source = connection.source
  } catch {
    return (
      <>
        <OutlookFlow
          sourceStatus="Conexión no disponible"
          sourceWarning
          recognitionStatus="En espera"
          pending={pending}
        />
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
        recognitionStatus={job && !needsReconnect ? 'Avisos nuevos del buzón' : 'En espera'}
        pending={pending}
      />
      <OutlookPanel
        action={
          connected && !needsReconnect ? (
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
                {job ? (
                  <Link href="/movimientos/historial-outlook" className={buttonStyles({ variant: 'quiet' })}>
                    Ver historial de Outlook <ChevronRight aria-hidden="true" className="size-4" />
                  </Link>
                ) : null}
                <ActionForm action={disconnectOutlook} submitLabel="Desconectar Outlook" variant="secondary">
                  <p className="text-ink-soft text-sm">
                    Acceso de solo lectura. Al desconectar se conservan los movimientos confirmados.
                  </p>
                </ActionForm>
              </div>
            </DetailDialog>
          ) : null
        }
      >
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
                  <OutlookSync />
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
          </>
        ) : (
          <ActionForm action={connectOutlook} submitLabel="Conectar Outlook">
            <p>Conecta tu cuenta personal de Microsoft para revisar avisos bancarios.</p>
            <p className="text-ink-soft text-sm">
              Microsoft concede acceso de lectura al buzón. Saldo procesa solo la carpeta que elijas.
            </p>
          </ActionForm>
        )}
      </OutlookPanel>
    </>
  )
}
