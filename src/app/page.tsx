import { ArrowUpRight } from 'lucide-react'
import Link from 'next/link'
import { readPlanning } from '@/application/planning'
import { MovementList } from '@/components/movements/movement-list'
import { Available } from '@/components/overview/available'
import { MonthFlow } from '@/components/overview/month-flow'
import { Upcoming } from '@/components/planning/upcoming'
import { buttonStyles } from '@/components/ui/button'
import { Detail } from '@/components/ui/detail'
import { formatMonth } from '@/components/ui/format'
import { isKnownZero, Measured } from '@/components/ui/money'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { HORIZONS } from '@/contracts'
import { planningOf } from './_data/planning'
import { first, getCommitments, getMode, getReader, getSession, type SearchParams } from './_data/reader'
import { SyncSummary } from './fuentes/outlook/sync-summary'
import { HorizonNav } from './horizon-nav'

export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const detailed = first(params.vista) === 'detalle'
  const reader = getReader(params)
  const planning = planningOf(getSession())
  const horizon = HORIZONS.find((value) => String(value) === first(params.meses)) ?? 1
  const [overview, recent, commitments, planned, accounts] = await Promise.all([
    reader.overview(),
    reader.movements({ accountId: null, status: null, from: null, to: null, search: null, cursor: null, limit: 5 }),
    detailed ? getCommitments(horizon) : null,
    planning ? readPlanning(horizon, { planning }) : null,
    detailed && planning ? reader.accounts() : null,
  ])

  if (!overview.ok || !recent.ok || (planned && !planned.ok) || (accounts && !accounts.ok)) {
    return (
      <>
        <PageHeader title="Inicio" />
        <LoadError />
      </>
    )
  }

  const data = overview.value
  const mode = getMode()
  const local = mode !== 'demo'
  if (recent.value.items.length === 0 && data.liquid.state === 'unknown') {
    return (
      <>
        <PageHeader title="Inicio" />
        <Notice title="Todavía no hay nada que mostrar">
          Agrega una cuenta con su saldo inicial para ver cuánto puedes gastar.
          <span className="mt-3 block">
            <Link href="/cuentas" className={buttonStyles({ variant: 'primary' })}>
              Ir a cuentas
            </Link>
          </span>
        </Notice>
        {mode === 'private' ? <SyncSummary /> : null}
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
        overview={data}
        detailed={detailed}
        summaryAction={
          <Link
            href={detailed ? '/' : `/?vista=detalle&meses=${horizon}`}
            className={buttonStyles({ variant: 'quiet' })}
          >
            {detailed ? 'Volver al resumen' : 'Ver desglose'}
          </Link>
        }
        horizonControl={planned ? <HorizonNav path="/" horizon={horizon} detail /> : null}
        reviewAction={
          data.reviewCount > 0 ? (
            <Link href={local ? '/revision' : '/movimientos?status=needs_review'}>
              {data.reviewCount === 1 ? '1 movimiento por revisar' : `${data.reviewCount} movimientos por revisar`}
            </Link>
          ) : null
        }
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
      <div className={detailed ? 'overview-columns' : 'min-w-0'}>
        <div className="min-w-0">
          <Section
            title="Últimos movimientos"
            action={
              <Link href="/movimientos" className={buttonStyles({ variant: 'quiet' })}>
                Ver todos <ArrowUpRight aria-hidden="true" className="size-4" />
              </Link>
            }
          >
            <MovementList items={recent.value.items} headingLevel={3} linked={local} />
          </Section>
        </div>
        {detailed ? (
          <aside className="overview-aside">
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
          </aside>
        ) : null}
      </div>
      <div className={detailed ? 'overview-footnotes' : 'mt-6'}>
        {detailed ? (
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
        ) : null}
        <SyncSummary />
      </div>
    </>
  )
}
