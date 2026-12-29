import type { Metadata } from 'next'
import { readyPurchases } from '@/application/ingestion/batch-review'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError } from '@/components/ui/states'
import { Unavailable } from '@/components/ui/unavailable'
import { proposeAll } from '@/domain/reconciliation'
import { deploymentOf } from '@/infrastructure/deployment'
import { INSTITUTION_PROFILES } from '@/infrastructure/ingestion/catalog'
import { getMode, getSession } from '../_data/reader'
import { OutlookConnection } from '../fuentes/outlook/connection'
import { OutlookFlow } from '../fuentes/outlook/flow'
import { OutlookPanel } from '../fuentes/outlook/panel'
import { Automation, SampleMailbox } from './view'

export const metadata: Metadata = { title: 'Automatización' }

export default async function AutomationPage({ searchParams }: { searchParams: Promise<{ outlook?: string }> }) {
  const outlook = (await searchParams).outlook
  const session = getSession()
  if (!session) {
    return (
      <Unavailable
        title="Automatización"
        meanwhile="No hay ninguna fuente conectada. Saldo no lee tu correo ni tus cuentas."
        planned={[
          'Importar cartolas y revisarlas antes de guardarlas.',
          'Conectar fuentes con tu permiso y revocarlas cuando quieras.',
          'Resolver conflictos y definir reglas.',
        ]}
      />
    )
  }
  const [basis, accounts, categories, plans] = await Promise.all([
    session.imports.basis(),
    session.reader.accounts(),
    session.categories.list(),
    session.planning.basis(),
  ])
  const mode = getMode()
  const synthetic = deploymentOf(process.env).kind === 'synthetic'
  const localSample = mode === 'local' && synthetic
  const pending = basis.ok ? basis.value.pendingCount : null
  const canReviewBatch =
    basis.ok && plans.ok && readyPurchases(basis.value, proposeAll(basis.value, plans.value)).length > 0
  return (
    <>
      <PageHeader title="Automatización" />
      <div className="automation-layout">
        {localSample ? (
          <>
            <OutlookFlow
              sourceStatus="Buzón de prueba"
              sourceWarning={false}
              recognized={null}
              recognitionStatus="Al revisar el buzón"
              pending={pending}
            />
            <OutlookPanel>{basis.ok ? <SampleMailbox basis={basis.value} /> : <LoadError />}</OutlookPanel>
          </>
        ) : (
          <OutlookConnection result={outlook} pending={pending} />
        )}
        {basis.ok && accounts.ok && categories.ok ? (
          <Automation
            samples={synthetic && !localSample}
            showDocumentSample={mode === 'private' && synthetic}
            basis={basis.value}
            canReviewBatch={canReviewBatch}
            institutions={INSTITUTION_PROFILES}
            accounts={accounts.value}
            categories={categories.value}
          />
        ) : (
          <LoadError />
        )}
      </div>
    </>
  )
}
