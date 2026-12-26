import type { ReactNode } from 'react'
import { readPlanning } from '@/application/planning'
import type { PlanningStore, SaldoSession } from '@/application/ports'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { formatFullDay } from '@/components/ui/format'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError } from '@/components/ui/states'
import type { CalendarDate, Horizon } from '@/contracts'
import { HorizonNav } from '../horizon-nav'
import { agendaOf } from './agenda'
import { ExpenseBreakdown } from './expense-breakdown'
import { Agenda, RecurrenceForm, Recurrences } from './view'

/** La planificación con base persistida: cronología, confirmaciones y lo que se repite. */
export async function PlanningView({
  session,
  planning,
  horizon,
  showHorizon,
  children,
  expensePeriod,
}: {
  session: SaldoSession
  planning: PlanningStore
  horizon: Horizon
  showHorizon: boolean
  children: ReactNode
  expensePeriod?: { from: CalendarDate; to: CalendarDate } | undefined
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
          {items.length > 0 || basis.recurrences.length > 0 || showHorizon ? (
            <HorizonNav path="/planificacion" horizon={horizon} />
          ) : null}
          <DetailDialog
            title="Nueva recurrencia"
            trigger="Agregar compromiso"
            className={buttonStyles({ variant: 'primary' })}
          >
            <RecurrenceForm accounts={accounts.value} categories={categories.value} />
          </DetailDialog>
        </div>
      </PageHeader>
      <div className="space-y-8">
        {expensePeriod ? (
          <ExpenseBreakdown reader={session.reader} categories={categories.value} {...expensePeriod} />
        ) : null}
        {items.length ? (
          <Section title={`Calendario hasta el ${formatFullDay(availability.until)}`}>
            <Agenda items={items} />
          </Section>
        ) : null}
        {basis.recurrences.length ? (
          <Recurrences recurrences={basis.recurrences} accounts={accounts.value} categories={categories.value} />
        ) : null}
        {children}
      </div>
    </>
  )
}
