import type { Metadata } from 'next'
import Link from 'next/link'
import { CommitmentGaps, CommitmentList, CommitmentMonths, CommitmentTotals } from '@/components/planning/commitments'
import { Trend } from '@/components/planning/trend'
import { cn } from '@/components/ui/cn'
import { formatFullDay } from '@/components/ui/format'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { Unavailable } from '@/components/ui/unavailable'
import { HORIZONS } from '@/contracts'
import { first, getCommitments, getReader, type SearchParams } from '../_data/reader'

export const metadata: Metadata = { title: 'Planificación' }

const PLANNED = [
  'Ver el calendario de ingresos y obligaciones.',
  'Definir presupuestos por categoría.',
  'Comparar pagar al contado, en cuotas o más adelante.',
]

export default async function PlanningPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const horizon = HORIZONS.find((value) => String(value) === first(params.meses)) ?? 3
  const [commitments, trend] = await Promise.all([getCommitments(horizon), getReader(params).trend({ months: 6 })])

  if (commitments === null) return <Unavailable title="Planificación" planned={PLANNED} />

  return (
    <>
      <PageHeader title="Planificación" lead="Lo que ya debes y cuándo vence. No proyecta compras ni ingresos.">
        <nav aria-label="Horizonte" className="inline-flex max-w-full flex-wrap gap-1 rounded-lg bg-paper p-1">
          {HORIZONS.map((value) => (
            <Link
              key={value}
              href={`/planificacion?meses=${value}`}
              aria-current={value === horizon ? 'true' : undefined}
              className={cn(
                'flex min-h-11 items-center rounded-md px-4 text-sm',
                value === horizon ? 'bg-surface font-medium text-brand' : 'hover:bg-tint',
              )}
            >
              {value === 1 ? '1 mes' : `${value} meses`}
            </Link>
          ))}
        </nav>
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
          {commitments.value.months.length > 0 ? (
            <Section title="Por mes">
              <CommitmentMonths months={commitments.value.months} />
            </Section>
          ) : null}
          {commitments.value.undated.length + commitments.value.unscheduled.length > 0 ? (
            <Section title="Sin fecha conocida">
              <CommitmentGaps undated={commitments.value.undated} unscheduled={commitments.value.unscheduled} />
            </Section>
          ) : null}
        </div>
      ) : (
        <LoadError />
      )}

      <Section title="Evolución de los últimos meses">
        {!trend.ok ? (
          <Notice title="Evolución no disponible">No pudimos calcularla. Tus registros no cambiaron.</Notice>
        ) : trend.value.length === 0 ? (
          <p className="text-ink-soft text-sm">Aparecerá cuando agregues una cuenta.</p>
        ) : (
          <Trend months={trend.value} />
        )}
      </Section>
    </>
  )
}
