import { ArrowRight, ArrowUpRight } from 'lucide-react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { readPlanning } from '@/application/planning'
import { MovementList } from '@/components/movements/movement-list'
import { Available } from '@/components/overview/available'
import { buttonStyles } from '@/components/ui/button'
import { cn } from '@/components/ui/cn'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { HORIZONS } from '@/contracts'
import { planningOf } from './_data/planning'
import { first, getMode, getReader, getSession, type SearchParams } from './_data/reader'

export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const query = new URLSearchParams()
  for (const key of ['meses', 'escenario'] as const) {
    const value = first(params[key])
    if (value) query.set(key, value)
  }
  const breakdownHref = query.size ? `/desglose?${query}` : '/desglose'
  if (first(params.vista) === 'detalle') redirect(breakdownHref)
  const reader = getReader(params)
  const planning = planningOf(getSession())
  const horizon = HORIZONS.find((value) => String(value) === first(params.meses)) ?? 1
  const [overview, recent, planned] = await Promise.all([
    reader.overview(),
    reader.movements({ accountId: null, status: null, from: null, to: null, search: null, cursor: null, limit: 5 }),
    planning ? readPlanning(horizon, { planning }) : null,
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
            <Link href="/cuentas" className={buttonStyles({ variant: 'primary' })}>
              Ir a cuentas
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
        overview={data}
        detailed={false}
        {...(planned ? { summaryAvailability: planned.value.availability } : {})}
        summaryAction={
          <Link href={breakdownHref} className={cn(buttonStyles({ variant: 'quiet' }), 'px-0 underline')}>
            Ir al desglose financiero <ArrowRight aria-hidden="true" className="size-4" />
          </Link>
        }
        reviewAction={
          data.reviewCount > 0 ? (
            <Link href={local ? '/revision' : '/movimientos?status=needs_review'}>
              {data.reviewCount === 1 ? '1 movimiento por revisar' : `${data.reviewCount} movimientos por revisar`}
            </Link>
          ) : null
        }
      />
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
    </>
  )
}
