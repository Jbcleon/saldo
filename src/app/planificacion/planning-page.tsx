import { CalendarRange } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { readPlanning } from '@/application/planning'
import type { PlanningStore, SaldoSession } from '@/application/ports'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { fieldStyles } from '@/components/ui/form-field'
import { formatFullDay, formatMonth } from '@/components/ui/format'
import { PageHeader } from '@/components/ui/page-header'
import { SectionPanel } from '@/components/ui/section-panel'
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
  expenseMonths,
  statementExpense,
}: {
  session: SaldoSession
  planning: PlanningStore
  horizon: Horizon
  showHorizon: boolean
  children: ReactNode
  statementExpense?: string | undefined
  expenseMonths: readonly CalendarDate[]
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
  const hasOpenAccounts = accounts.value.some(({ status }) => status === 'open')
  return (
    <>
      <PageHeader title="Planificación">
        <div className="planning-controls">
          {items.length > 0 || basis.recurrences.length > 0 || showHorizon ? (
            <HorizonNav path="/planificacion" horizon={horizon} />
          ) : null}
          {hasOpenAccounts ? (
            <DetailDialog
              title="Nueva recurrencia"
              trigger="Agregar compromiso"
              className={buttonStyles({ variant: 'primary' })}
            >
              <RecurrenceForm accounts={accounts.value} categories={categories.value} />
            </DetailDialog>
          ) : (
            <Link href="/cuentas/nueva" className={buttonStyles({ variant: 'primary' })}>
              Agregar cuenta
            </Link>
          )}
        </div>
      </PageHeader>
      {!hasOpenAccounts ? (
        <p className="mb-6 text-ink-soft text-sm">Agrega una cuenta para planificar tus próximos ingresos y gastos.</p>
      ) : null}
      <div className="space-y-6">
        {expensePeriod && expenseMonths.length > 1 ? (
          <form action="/planificacion" className="flex flex-wrap items-end gap-2">
            {showHorizon ? <input type="hidden" name="meses" value={horizon} /> : null}
            <div className="min-w-0 space-y-2">
              <label className="block text-sm" htmlFor="expense-month">
                Mes de gastos
              </label>
              <select
                id="expense-month"
                name="mes"
                defaultValue={expensePeriod.from.slice(0, 7)}
                className={fieldStyles}
              >
                {[...expenseMonths].reverse().map((date) => (
                  <option key={date} value={date.slice(0, 7)}>
                    {formatMonth(date)} {date.slice(0, 4)}
                  </option>
                ))}
              </select>
            </div>
            <button className={buttonStyles()} type="submit">
              Ver mes
            </button>
          </form>
        ) : null}
        {expensePeriod ? (
          <ExpenseBreakdown
            reader={session.reader}
            categories={categories.value}
            statementExpense={statementExpense}
            {...expensePeriod}
          />
        ) : null}
        {items.length ? (
          <SectionPanel title={`Calendario hasta el ${formatFullDay(availability.until)}`} icon={CalendarRange}>
            <Agenda items={items} />
          </SectionPanel>
        ) : null}
        {basis.recurrences.length ? (
          <Recurrences recurrences={basis.recurrences} accounts={accounts.value} categories={categories.value} />
        ) : null}
        {children}
      </div>
    </>
  )
}
