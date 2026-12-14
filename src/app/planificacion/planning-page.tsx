import type { ReactNode } from 'react'
import { readPlanning } from '@/application/planning'
import type { PlanningStore, SaldoSession } from '@/application/ports'
import { formatFullDay } from '@/components/ui/format'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError } from '@/components/ui/states'
import type { Horizon } from '@/contracts'
import { HorizonNav } from '../horizon-nav'
import { agendaOf } from './agenda'
import { Agenda, Recurrences } from './view'

/** La planificación con base persistida: cronología, confirmaciones y lo que se repite. */
export async function PlanningView({
  session,
  planning,
  horizon,
  children,
}: {
  session: SaldoSession
  planning: PlanningStore
  horizon: Horizon | null
  children: ReactNode
}) {
  const [read, accounts, categories] = await Promise.all([
    readPlanning(horizon, { planning }),
    session.reader.accounts(),
    session.categories.list(),
  ])
  if (!read.ok || !accounts.ok || !categories.ok) {
    return (
      <>
        <PageHeader title="Planificación" />
        <LoadError />
      </>
    )
  }
  const { basis, availability } = read.value
  const names = new Map(accounts.value.map(({ id, name }) => [id, name]))
  const items = agendaOf(read.value, names)
  return (
    <>
      <PageHeader title="Planificación">
        <HorizonNav path="/planificacion" horizon={horizon ?? basis.horizon} />
      </PageHeader>
      <Section title={`Calendario hasta el ${formatFullDay(availability.until)}`}>
        <Agenda items={items} />
      </Section>
      <Recurrences recurrences={basis.recurrences} accounts={accounts.value} categories={categories.value} />
      {children}
    </>
  )
}
