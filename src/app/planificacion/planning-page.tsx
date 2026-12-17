import type { ReactNode } from 'react'
import { readPlanning } from '@/application/planning'
import type { PlanningStore, SaldoSession } from '@/application/ports'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { formatFullDay } from '@/components/ui/format'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError } from '@/components/ui/states'
import type { Horizon } from '@/contracts'
import { HorizonNav } from '../horizon-nav'
import { agendaOf } from './agenda'
import { Agenda, RecurrenceForm, Recurrences } from './view'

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
        <div className="planning-controls">
          <HorizonNav path="/planificacion" horizon={horizon ?? basis.horizon} />
          <DetailDialog
            title="Nueva recurrencia"
            trigger="Agregar compromiso"
            className={buttonStyles({ variant: 'primary' })}
          >
            <RecurrenceForm accounts={accounts.value} categories={categories.value} />
          </DetailDialog>
        </div>
      </PageHeader>
      <Section title={`Calendario hasta el ${formatFullDay(availability.until)}`}>
        <Agenda items={items} />
      </Section>
      <Recurrences recurrences={basis.recurrences} accounts={accounts.value} categories={categories.value} />
      {children}
    </>
  )
}
