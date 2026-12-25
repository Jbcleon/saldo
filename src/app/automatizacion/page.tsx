import type { Metadata } from 'next'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError } from '@/components/ui/states'
import { Unavailable } from '@/components/ui/unavailable'
import { deploymentOf } from '@/infrastructure/deployment'
import { INSTITUTION_PROFILES } from '@/infrastructure/ingestion/catalog'
import { getMode, getSession } from '../_data/reader'
import { OutlookConnection } from '../fuentes/outlook/connection'
import { Automation, DocumentImport } from './view'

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
  const [basis, accounts, categories] = await Promise.all([
    session.imports.basis(),
    session.reader.accounts(),
    session.categories.list(),
  ])
  return (
    <>
      <PageHeader title="Automatización" />
      <OutlookConnection result={outlook} />
      {basis.ok && accounts.ok && categories.ok ? (
        <>
          <Automation
            samples={deploymentOf(process.env).kind === 'synthetic'}
            basis={basis.value}
            institutions={INSTITUTION_PROFILES}
            accounts={accounts.value}
            categories={categories.value}
          />
          <Section title="Importación manual">
            <DocumentImport
              institutions={INSTITUTION_PROFILES}
              samples={getMode() === 'private' && deploymentOf(process.env).kind === 'synthetic'}
            />
          </Section>
        </>
      ) : (
        <LoadError />
      )}
    </>
  )
}
