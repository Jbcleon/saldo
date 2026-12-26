import type { Metadata } from 'next'
import { CommitmentGaps, CommitmentList, CommitmentMonths, CommitmentTotals } from '@/components/planning/commitments'
import { Trend } from '@/components/planning/trend'
import { formatFullDay } from '@/components/ui/format'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { Unavailable } from '@/components/ui/unavailable'
import { HORIZONS } from '@/contracts'
import { planningOf } from '../_data/planning'
import { first, getCommitments, getReader, getSession, type SearchParams } from '../_data/reader'
import { HorizonNav } from '../horizon-nav'
import { PlanningView } from './planning-page'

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
  const [commitments, trend] = await Promise.all([getCommitments(horizon), getReader(params).trend({ months: 6 })])
  const latest = trend.ok ? trend.value.at(-1) : undefined
  const evolution =
    !trend.ok || trend.value.length > 0 ? (
      <div id="evolucion">
        <Section title="Evolución de los últimos meses">
          {!trend.ok ? (
            <Notice title="Evolución no disponible">No pudimos calcularla. Tus registros no cambiaron.</Notice>
          ) : (
            <Trend months={trend.value} />
          )}
        </Section>
      </div>
    ) : null
  const byMonth =
    commitments?.ok && commitments.value.months.length > 0 ? (
      <Section title="Por mes">
        <CommitmentMonths months={commitments.value.months} />
      </Section>
    ) : null

  if (session && planning) {
    return (
      <PlanningView
        session={session}
        planning={planning}
        horizon={horizon}
        showHorizon={chosen !== null}
        expensePeriod={latest}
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
          <Section title={`Pagos hasta el ${formatFullDay(commitments.value.until)}`}>
            {commitments.value.totals.length > 0 ? <CommitmentTotals totals={commitments.value.totals} /> : null}
            {commitments.value.items.length > 0 ? (
              <CommitmentList items={commitments.value.items} />
            ) : (
              <p className="text-ink-soft text-sm">No hay pagos de tarjeta con fecha en este período.</p>
            )}
          </Section>
          {byMonth}
          {commitments.value.undated.length + commitments.value.unscheduled.length > 0 ? (
            <Section title="Sin fecha conocida">
              <CommitmentGaps undated={commitments.value.undated} unscheduled={commitments.value.unscheduled} />
            </Section>
          ) : null}
        </div>
      ) : (
        <LoadError />
      )}

      {evolution}
    </>
  )
}
