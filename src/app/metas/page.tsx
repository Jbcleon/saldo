import type { Metadata } from 'next'
import { readPlanning } from '@/application/planning'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError } from '@/components/ui/states'
import { Unavailable } from '@/components/ui/unavailable'
import { planningOf } from '../_data/planning'
import { getSession } from '../_data/reader'
import { obligationsOf } from './obligations'
import { Goals } from './view'

export const metadata: Metadata = { title: 'Metas' }

export default async function GoalsPage() {
  const session = getSession()
  const planning = planningOf(session)
  if (!session || !planning) {
    return (
      <Unavailable
        title="Metas"
        planned={['Reservar dinero para una meta sin contarlo dos veces.', 'Seguir aportes y progreso.']}
      />
    )
  }
  const [read, accounts] = await Promise.all([readPlanning(null, { planning }), session.reader.accounts()])
  return (
    <>
      <PageHeader title="Metas" />
      {read.ok && accounts.ok ? (
        <Goals
          goals={read.value.basis.goals}
          progress={read.value.goals}
          accounts={accounts.value}
          obligations={obligationsOf(read.value.basis, accounts.value)}
        />
      ) : (
        <LoadError />
      )}
    </>
  )
}
