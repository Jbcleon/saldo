import { Activity, ArrowUpRight, CalendarRange, ChartNoAxesColumnIncreasing, Landmark } from 'lucide-react'
import Link from 'next/link'
import { readPlanning } from '@/application/planning'
import { MovementList } from '@/components/movements/movement-list'
import { Available } from '@/components/overview/available'
import { MonthFlow } from '@/components/overview/month-flow'
import { Trend } from '@/components/planning/trend'
import { Upcoming } from '@/components/planning/upcoming'
import { buttonStyles } from '@/components/ui/button'
import { Detail } from '@/components/ui/detail'
import { formatMonth } from '@/components/ui/format'
import { isKnownZero, Measured } from '@/components/ui/money'
import { PageHeader } from '@/components/ui/page-header'
import { SectionPanel } from '@/components/ui/section-panel'
import { LoadError, Notice } from '@/components/ui/states'
import { HORIZONS } from '@/contracts'
import { planningOf } from './_data/planning'
import { first, getCommitments, getMode, getReader, getSession, type SearchParams } from './_data/reader'
import { HorizonNav } from './horizon-nav'

export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const reader = getReader(params)
  const planning = planningOf(getSession())
  const horizon = HORIZONS.find((value) => String(value) === first(params.meses)) ?? 1
  const [overview, recent, trend, commitments, planned, accounts] = await Promise.all([
    reader.overview(),
    reader.movements({ accountId: null, status: null, from: null, to: null, search: null, cursor: null, limit: 5 }),
    reader.trend({ months: 6 }),
    getCommitments(horizon),
    planning ? readPlanning(horizon, { planning }) : null,
    planning ? reader.accounts() : null,
  ])

  if (!overview.ok || !recent.ok || (planned && !planned.ok)) {
    return (
      <>
        <PageHeader title="Inicio" />
        <LoadError />
      </>
    )
  }

  const data = overview.value
  const local = getMode() !== 'demo'
  if (recent.value.items.length === 0 && data.liquid.state === 'unknown') {
    return (
      <>
        <PageHeader title="Inicio" />
        <Notice title="Todavía no hay nada que mostrar">
          Agrega una cuenta con su saldo inicial para ver cuánto puedes gastar.
          <span className="mt-3 block">
            <Link href={local ? '/cuentas/nueva' : '/cuentas'} className={buttonStyles({ variant: 'primary' })}>
              {local ? 'Agregar cuenta' : 'Ir a cuentas'}
            </Link>
          </span>
        </Notice>
      </>
    )
  }

  return (
    <>
      <PageHeader title="Inicio">
        {local ? (
          <Link href="/registrar" className={buttonStyles({ variant: 'primary' })}>
            Registrar
          </Link>
        ) : null}
      </PageHeader>
      <Available
        id="desglose"
        overview={data}
        horizonControl={planned ? <HorizonNav path="/#desglose" horizon={horizon} /> : null}
        {...(planned
          ? {
              planned: {
                availability: planned.value.availability,
                accountNames: new Map(accounts?.ok ? accounts.value.map(({ id, name }) => [id, name]) : []),
                goalNames: new Map(planned.value.basis.goals.map(({ id, name }) => [id, name])),
              },
            }
          : {})}
        reviewAction={
          data.reviewCount > 0 ? (
            <Link href={local ? '/revision' : '/movimientos?status=needs_review'}>
              {data.reviewCount === 1 ? '1 movimiento por revisar' : `${data.reviewCount} movimientos por revisar`}
            </Link>
          ) : null
        }
      />

      <div className="overview-columns">
        <SectionPanel
          title="Últimos movimientos"
          icon={Activity}
          action={
            <Link href="/movimientos" className={buttonStyles({ variant: 'quiet' })}>
              Ver todos <ArrowUpRight aria-hidden="true" className="size-4" />
            </Link>
          }
        >
          <MovementList items={recent.value.items} headingLevel={3} linked={local} />
        </SectionPanel>
        <SectionPanel title={`En ${formatMonth(data.month.from)}`} icon={CalendarRange}>
          <MonthFlow month={data.month} />
        </SectionPanel>
      </div>
      <div className="my-8">
        <SectionPanel title="Ingresos y gastos por mes" icon={ChartNoAxesColumnIncreasing}>
          {!trend.ok ? (
            <Notice title="Evolución no disponible">No pudimos calcular la evolución de los últimos meses.</Notice>
          ) : trend.value.length ? (
            <Trend months={trend.value} collapseDetails />
          ) : (
            <p className="text-ink-soft text-sm">Aparecerán cuando agregues una cuenta.</p>
          )}
        </SectionPanel>
      </div>
      <div className="grid gap-8 lg:grid-cols-2">
        <SectionPanel
          title="Patrimonio"
          icon={Landmark}
          action={
            <Link href="/cuentas" aria-label="Ver cuentas y patrimonio" className={buttonStyles({ variant: 'quiet' })}>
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
        </SectionPanel>
        {commitments ? (
          <SectionPanel
            title="Lo que viene"
            icon={CalendarRange}
            action={
              <Link
                href="/planificacion"
                aria-label="Ver la planificación"
                className={buttonStyles({ variant: 'quiet' })}
              >
                <ArrowUpRight aria-hidden="true" className="size-4" />
              </Link>
            }
          >
            {commitments.ok ? <Upcoming commitments={commitments.value} /> : <LoadError />}
          </SectionPanel>
        ) : null}
      </div>
    </>
  )
}
