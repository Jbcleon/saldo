import { CalendarRange, ChartNoAxesColumnIncreasing, Clock } from 'lucide-react'
import type { Metadata } from 'next'
import { CommitmentGaps, CommitmentList, CommitmentMonths, CommitmentTotals } from '@/components/planning/commitments'
import { Trend } from '@/components/planning/trend'
import { formatFullDay } from '@/components/ui/format'
import { PageHeader } from '@/components/ui/page-header'
import { SectionPanel } from '@/components/ui/section-panel'
import { LoadError, Notice } from '@/components/ui/states'
import { Unavailable } from '@/components/ui/unavailable'
import { HORIZONS } from '@/contracts'
import { planningOf } from '../_data/planning'
import { first, getCommitments, getReader, getSession, type SearchParams } from '../_data/reader'
import { HorizonNav } from '../horizon-nav'
import { PlanningView } from './planning-page'
import { includeStatementTotals } from './statement-totals'

export const metadata: Metadata = { title: 'Planificación' }

const PLANNED = [
  'Ver el calendario de ingresos y obligaciones.',
  'Definir presupuestos por categoría.',
  'Comparar pagar al contado, en cuotas o más adelante.',
]

export default async function PlanningPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const chosen = HORIZONS.find((value) => String(value) === first(params.meses)) ?? null
  const session = getSession()
  const planning = planningOf(session)
  const horizon = chosen ?? 3
  const reader = getReader(params)
  const [commitments, originalTrend] = await Promise.all([getCommitments(horizon), reader.trend({ months: 6 })])
  const { trend, included, unavailable } = await includeStatementTotals(reader, originalTrend)
  const periods = trend.ok ? trend.value : []
  const selectedMonth = first(params.mes)
  const expensePeriod = periods.find(({ from }) => from.slice(0, 7) === selectedMonth) ?? periods.at(-1)
  const evolution =
    !trend.ok || trend.value.length > 0 ? (
      <div id="evolucion">
        <SectionPanel
          title={trend.ok && trend.value.length === 1 ? 'Ingresos y gastos del mes' : 'Evolución de los últimos meses'}
          icon={ChartNoAxesColumnIncreasing}
        >
          {!trend.ok ? (
            <Notice title="Evolución no disponible">No pudimos calcularla. Tus registros no cambiaron.</Notice>
          ) : (
            <>
              {included ? (
                <p className="mb-2 text-ink-soft text-sm">
                  Incluye ingresos y gastos identificados en cartolas históricas en CLP.
                </p>
              ) : null}
              {unavailable ? (
                <p className="mb-2 text-ink-soft text-sm">No pudimos consultar el historial de cartolas completo.</p>
              ) : null}
              <Trend months={trend.value} />
            </>
          )}
        </SectionPanel>
      </div>
    ) : null
  const byMonth =
    commitments?.ok && commitments.value.months.length > 0 ? (
      <SectionPanel title="Pagos por mes" icon={CalendarRange}>
        <CommitmentMonths months={commitments.value.months} />
      </SectionPanel>
    ) : null

  if (session && planning) {
    return (
      <PlanningView
        session={session}
        planning={planning}
        horizon={horizon}
        showHorizon={chosen !== null}
        expensePeriod={expensePeriod}
        expenseMonths={periods.map(({ from }) => from)}
        expenseSelection={{
          category: first(params.categoria) ?? null,
          unit: first(params.moneda) ?? null,
          page: Number(first(params.pagGastos) ?? 1),
        }}
      >
        {byMonth}
        {evolution}
      </PlanningView>
    )
  }

  if (commitments === null) return <Unavailable title="Planificación" planned={PLANNED} />

  return (
    <>
      <PageHeader title="Planificación" lead="Lo que ya debes y cuándo vence. No proyecta compras ni ingresos.">
        <HorizonNav path="/planificacion" horizon={horizon} />
      </PageHeader>

      {commitments.ok ? (
        <div className="space-y-10">
          <SectionPanel title={`Pagos hasta el ${formatFullDay(commitments.value.until)}`} icon={CalendarRange}>
            {commitments.value.totals.length > 0 ? <CommitmentTotals totals={commitments.value.totals} /> : null}
            {commitments.value.items.length > 0 ? (
              <CommitmentList items={commitments.value.items} />
            ) : (
              <p className="text-ink-soft text-sm">No hay pagos de tarjeta con fecha en este período.</p>
            )}
          </SectionPanel>
          {byMonth}
          {commitments.value.undated.length + commitments.value.unscheduled.length > 0 ? (
            <SectionPanel title="Sin fecha conocida" icon={Clock}>
              <CommitmentGaps undated={commitments.value.undated} unscheduled={commitments.value.unscheduled} />
            </SectionPanel>
          ) : null}
        </div>
      ) : (
        <LoadError />
      )}

      {evolution}
    </>
  )
}
