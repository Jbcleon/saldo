import { RefreshCwOff } from 'lucide-react'
import Link from 'next/link'
import { MovementList } from '@/components/movements/movement-list'
import { Available } from '@/components/overview/available'
import { buttonStyles } from '@/components/ui/button'
import { formatFullDay, formatMonth } from '@/components/ui/format'
import { Measured } from '@/components/ui/money'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { getReader, type SearchParams } from './_data/reader'

export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const reader = getReader(await searchParams)
  const [overview, recent] = await Promise.all([
    reader.overview(),
    reader.movements({ accountId: null, status: null, from: null, to: null, search: null, cursor: null, limit: 5 }),
  ])

  if (!overview.ok || !recent.ok) {
    return (
      <>
        <PageHeader title="Inicio" />
        <LoadError />
      </>
    )
  }

  const data = overview.value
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
      <PageHeader title="Inicio" lead={`Tu situación al ${formatFullDay(data.today)}.`} />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-8">
          <Available overview={data} />
          <Section
            title="Últimos movimientos"
            action={
              <Link href="/movimientos" className={buttonStyles({ variant: 'quiet' })}>
                Ver todos
              </Link>
            }
          >
            <MovementList items={recent.value.items} headingLevel={3} />
          </Section>
        </div>

        <div className="min-w-0 space-y-8">
          {data.reviewCount > 0 ? (
            <Link
              href="/movimientos?status=needs_review"
              className="block rounded-xl border border-rule bg-notice p-4 hover:border-rule-strong"
            >
              <span className="block font-semibold text-lg">
                {data.reviewCount === 1 ? '1 movimiento por revisar' : `${data.reviewCount} movimientos por revisar`}
              </span>
              <span className="block text-ink-soft text-sm">Mientras tanto, algunas cifras son estimadas.</span>
            </Link>
          ) : null}

          <Section title="Patrimonio">
            <Measured value={data.netWorth} className="font-medium text-4xl tracking-tight" />
            <p className="mt-2 text-ink-soft text-sm">Lo que tienes menos lo que debes.</p>
            <dl className="mt-4 flex items-baseline justify-between gap-4 border-rule border-t pt-3">
              <dt>Diferencia de cambio sin realizar</dt>
              <dd className="text-right">
                <Measured value={data.fxUnrealized} />
              </dd>
            </dl>
          </Section>

          <Section title={`En ${formatMonth(data.month.from)}`}>
            <dl className="divide-y divide-rule">
              {(
                [
                  ['Ingresos', data.month.income],
                  ['Gastos', data.month.expense],
                  ['Diferencia de cambio realizada', data.month.fxRealized],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="flex items-baseline justify-between gap-4 py-2">
                  <dt>{label}</dt>
                  <dd className="text-right font-semibold">
                    <Measured value={value} />
                  </dd>
                </div>
              ))}
            </dl>
          </Section>

          <Section title="Lo que viene">
            <Notice title="Proyección y obligaciones aún no disponibles">
              Todavía no calculamos vencimientos ni saldo proyectado.
            </Notice>
          </Section>

          <Section title="Sincronización">
            <Notice icon={RefreshCwOff} title="Ninguna fuente conectada">
              No se importa nada automáticamente.{' '}
              <Link href="/automatizacion" className="text-brand underline underline-offset-4">
                Ver fuentes previstas
              </Link>
            </Notice>
          </Section>
        </div>
      </div>
    </>
  )
}
