import { ActionForm } from '@/components/forms/action-form'
import { Section } from '@/components/ui/page-header'
import { Notice } from '@/components/ui/states'
import { outlookEnabled, withOutlookStore } from '@/infrastructure/ingestion/mail/runtime'
import { verifiedMailSession } from '@/infrastructure/ingestion/mail/session'
import { authenticatedClient } from '../../_auth/server'
import { connectOutlook, disconnectOutlook } from './actions'

/** No muestra controles de una integración que el despliegue aún no ha habilitado. */
export async function OutlookConnection({ result }: { result?: string | undefined }) {
  if (!outlookEnabled(process.env)) return null
  const client = await authenticatedClient()
  let connected: boolean
  try {
    const session = await verifiedMailSession(client)
    connected = (await withOutlookStore(process.env, session, (store) => store.status())).connected
  } catch {
    return (
      <Notice title="Outlook no está disponible">No fue posible consultar la conexión. Inténtalo nuevamente.</Notice>
    )
  }
  return (
    <Section title="Outlook">
      <div className="max-w-2xl space-y-4">
        {result === 'error' ? (
          <Notice title="No se completó la conexión">
            Vuelve a conectar Outlook desde aquí. No se importaron movimientos.
          </Notice>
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
