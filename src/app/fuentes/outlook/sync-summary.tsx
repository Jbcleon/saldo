import { RefreshCw, RefreshCwOff } from 'lucide-react'
import Link from 'next/link'
import { Section } from '@/components/ui/page-header'
import { Notice } from '@/components/ui/states'
import { outlookEnabled } from '@/infrastructure/ingestion/mail/runtime'
import { authenticatedClient } from '../../_auth/server'
import { getMode } from '../../_data/reader'
import { formatOutlookRevision, readOutlookStatus } from './status'

async function OutlookSummary() {
  const client = await authenticatedClient()
  const connection = await readOutlookStatus(client).catch(() => null)
  if (!connection)
    return (
      <Notice title="No pudimos consultar Outlook" tone="warning">
        Vuelve a intentarlo desde Fuentes. <SourcesLink />
      </Notice>
    )

  if (!connection.connected) return <Disconnected />
  const job = connection.source?.job
  const needsReconnect = job?.error === 'unauthorized'
  const failed = job?.error === 'unavailable'
  const statusUnavailable = process.env.SALDO_MAIL_JOBS_ENABLED === 'approved' && !connection.source
  return (
    <Notice
      icon={RefreshCw}
      title={needsReconnect ? 'Outlook necesita reconexión' : 'Outlook conectado'}
      tone={needsReconnect || failed || statusUnavailable ? 'warning' : 'neutral'}
    >
      {job?.lastSyncedAt ? <p>Última revisión: {formatOutlookRevision(job.lastSyncedAt)}</p> : null}
      {failed ? <p>La última revisión falló. Saldo volverá a intentarlo.</p> : null}
      {statusUnavailable ? <p>No pudimos consultar el estado de la sincronización.</p> : null}
      {job?.running ? <p>Revisión en curso.</p> : null}
      {!job?.running && !job?.error && job?.phase === 'history' ? <p>Importando historial.</p> : null}
      {connection.source?.enabled && !job ? <p>Elige una carpeta y un período en Fuentes.</p> : null}
      <SourcesLink />
    </Notice>
  )
}

function SourcesLink() {
  return (
    <Link href="/automatizacion" className="text-brand underline underline-offset-4">
      Ver fuentes
    </Link>
  )
}

function Disconnected() {
  return (
    <Notice icon={RefreshCwOff} title="Ninguna fuente real conectada">
      <SourcesLink />
    </Notice>
  )
}

export function SyncSummary() {
  return (
    <Section title="Sincronización">
      {getMode() === 'private' && outlookEnabled(process.env) ? <OutlookSummary /> : <Disconnected />}
    </Section>
  )
}
