import { PostgresMailSources } from '@/infrastructure/ingestion/mail/jobs'
import { withOutlookStore } from '@/infrastructure/ingestion/mail/runtime'
import { verifiedMailSession } from '@/infrastructure/ingestion/mail/session'

const revisionDate = new Intl.DateTimeFormat('es-CL', {
  timeZone: 'America/Santiago',
  dateStyle: 'medium',
  timeStyle: 'short',
})

export const formatOutlookRevision = (date: string) => revisionDate.format(new Date(date))

export async function readOutlookStatus(client: Parameters<typeof verifiedMailSession>[0]) {
  const session = await verifiedMailSession(client)
  return withOutlookStore(process.env, session, async (store, _config, db) => {
    const { connected } = await store.status()
    const source =
      connected && process.env.SALDO_MAIL_JOBS_ENABLED === 'approved'
        ? await new PostgresMailSources(db, session).status().catch(() => null)
        : null
    return { connected, source }
  })
}
