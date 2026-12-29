import { CalendarRange } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { readPlanning } from '@/application/planning'
import type { PlanningStore, SaldoSession } from '@/application/ports'
import { Select } from '@/components/forms/fields'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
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
  expenseSelection,
}: {
  session: SaldoSession
  planning: PlanningStore
  horizon: Horizon
  showHorizon: boolean
  children: ReactNode
  expenseSelection: { category: string | null; unit: string | null; page: number }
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
        {expensePeriod ? (
          <ExpenseBreakdown
            reader={session.reader}
            categories={categories.value}
            months={expenseMonths}
            horizon={showHorizon ? horizon : null}
            params={expenseSelection}
            monthControl={
              expenseMonths.length > 1 ? (
                <form action="/planificacion#gastos" className="flex flex-wrap items-end gap-2">
                  {showHorizon ? <input type="hidden" name="meses" value={horizon} /> : null}
                  <Select label="Mes de gastos" name="mes" defaultValue={expensePeriod.from.slice(0, 7)}>
                    {[...expenseMonths].reverse().map((date) => (
                      <option key={date} value={date.slice(0, 7)}>
                        {formatMonth(date)} {date.slice(0, 4)}
                      </option>
                    ))}
                  </Select>
                  <button className={buttonStyles({ variant: 'secondary' })} type="submit">
                    Ver mes
                  </button>
                </form>
              ) : null
            }
            {...expensePeriod}
          />
        ) : null}
        {items.length || basis.recurrences.length || showHorizon ? (
          <div id="calendario" className="scroll-mt-6">
            <SectionPanel
              title={`Calendario hasta el ${formatFullDay(availability.until)}`}
              icon={CalendarRange}
              action={
                <HorizonNav
                  path="/planificacion#calendario"
                  horizon={horizon}
                  month={expensePeriod?.from.slice(0, 7)}
                />
              }
            >
              {items.length ? (
                <Agenda items={items} />
              ) : (
                <p className="text-ink-soft text-sm">Sin compromisos en este horizonte.</p>
              )}
            </SectionPanel>
          </div>
        ) : null}
        {basis.recurrences.length ? (
          <Recurrences recurrences={basis.recurrences} accounts={accounts.value} categories={categories.value} />
        ) : null}
        {children}
      </div>
    </>
  )
}
