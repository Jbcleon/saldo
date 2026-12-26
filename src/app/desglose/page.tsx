import { ArrowLeft, ArrowUpRight } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { readPlanning } from '@/application/planning'
import { Available } from '@/components/overview/available'
import { MonthFlow } from '@/components/overview/month-flow'
import { Trend } from '@/components/planning/trend'
import { Upcoming } from '@/components/planning/upcoming'
import { buttonStyles } from '@/components/ui/button'
import { Detail } from '@/components/ui/detail'
import { formatMonth } from '@/components/ui/format'
import { isKnownZero, Measured } from '@/components/ui/money'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { HORIZONS } from '@/contracts'
import { planningOf } from '../_data/planning'
import { first, getCommitments, getReader, getSession, type SearchParams } from '../_data/reader'
import { HorizonNav } from '../horizon-nav'

export const metadata: Metadata = { title: 'Desglose financiero' }

export default async function BreakdownPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const reader = getReader(params)
  const planning = planningOf(getSession())
  const horizon = HORIZONS.find((value) => String(value) === first(params.meses)) ?? 1
  const [overview, trend, commitments, planned, accounts] = await Promise.all([
    reader.overview(),
    reader.trend({ months: 6 }),
    getCommitments(horizon),
    planning ? readPlanning(horizon, { planning }) : null,
    planning ? reader.accounts() : null,
  ])
  const scenario = first(params.escenario)
  const homeHref = scenario ? `/?${new URLSearchParams({ escenario: scenario })}` : '/'
  const header = (
    <PageHeader title="Desglose financiero">
      <Link href={homeHref} className={buttonStyles({ variant: 'quiet' })}>
        <ArrowLeft aria-hidden="true" className="size-4" /> Volver a Inicio
      </Link>
    </PageHeader>
  )

  if (!overview.ok || (planned && !planned.ok) || (accounts && !accounts.ok)) {
    return (
      <>
        {header}
        <LoadError />
      </>
    )
  }
  const data = overview.value

  return (
    <>
      {header}
      <Available
        overview={data}
        horizonControl={planned ? <HorizonNav path="/desglose" horizon={horizon} /> : null}
        {...(planned
          ? {
              planned: {
                availability: planned.value.availability,
                accountNames: new Map(accounts?.value.map(({ id, name }) => [id, name])),
                goalNames: new Map(planned.value.basis.goals.map(({ id, name }) => [id, name])),
              },
            }
          : {})}
      />
      <div className="pb-8">
        <Section title="Ingresos y gastos por mes">
          {!trend.ok ? (
            <Notice title="Evolución no disponible">No pudimos calcular la evolución de los últimos meses.</Notice>
          ) : trend.value.length ? (
            <Trend months={trend.value} collapseDetails />
          ) : (
            <p className="text-ink-soft text-sm">Aparecerán cuando agregues una cuenta.</p>
          )}
        </Section>
      </div>
      <div className="grid gap-8 lg:grid-cols-2">
        <Section title={`En ${formatMonth(data.month.from)}`}>
          <MonthFlow month={data.month} />
        </Section>
        <Section
          title="Patrimonio"
          action={
            <Link href="/cuentas" aria-label="Ver cuentas y patrimonio" className="icon-link">
              <ArrowUpRight aria-hidden="true" className="size-4" />
            </Link>
          }
        >
          <Measured value={data.netWorth} className="font-medium text-3xl tracking-tight" />
          <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-3 text-sm">
            <div>
              <dt className="text-ink-soft">Lo que tienes</dt>
              <dd className="mt-1">
                <Measured value={data.assets} />
              </dd>
            </div>
            <div>
              <dt className="text-ink-soft">Lo que debes</dt>
              <dd className="mt-1">
                <Measured value={data.liabilities} />
              </dd>
            </div>
          </dl>
          <Detail label="Ver detalle">
            <p>El patrimonio es lo que tienes menos lo que debes.</p>
            <dl className="mt-3">
              <dt className="text-ink-soft">Diferencia de cambio sin realizar</dt>
              <dd className="mt-1">
                <Measured value={data.fxUnrealized} />
              </dd>
              {isKnownZero(data.ufUnrealized) ? null : (
                <>
                  <dt className="mt-3 text-ink-soft">Reajuste UF sin realizar</dt>
                  <dd className="mt-1">
                    <Measured value={data.ufUnrealized} />
                  </dd>
                </>
              )}
            </dl>
          </Detail>
        </Section>
      </div>
      <Section
        title="Lo que viene"
        action={
          commitments ? (
            <Link href="/planificacion" aria-label="Ver la planificación" className="icon-link">
              <ArrowUpRight aria-hidden="true" className="size-4" />
            </Link>
          ) : undefined
        }
      >
        {commitments === null ? (
          <Notice title="Proyección y obligaciones aún no disponibles">
            Todavía no calculamos vencimientos ni saldo proyectado.
          </Notice>
        ) : commitments.ok ? (
          <Upcoming commitments={commitments.value} />
        ) : (
          <LoadError />
        )}
      </Section>
    </>
  )
}
