import { randomUUID } from 'node:crypto'
import { ArrowLeft, CalendarDays, FileText } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { readCards } from '@/application/cards'
import { civilDate } from '@/application/dates'
import { CardFigures, StatementFacts } from '@/components/cards/card-figures'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field } from '@/components/forms/fields'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { formatFullDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { PageHeader } from '@/components/ui/page-header'
import { SectionPanel } from '@/components/ui/section-panel'
import { LoadError, Notice } from '@/components/ui/states'
import { AccountIdSchema, type CardSummary } from '@/contracts'
import { first, getSession, type SearchParams } from '../../_data/reader'
import * as actions from '../../_forms/actions'
import { ClosingPayments } from './closing-payments'

export const metadata: Metadata = { title: 'Tarjeta' }

function Upcoming({ upcoming }: { upcoming: CardSummary['upcoming'] }) {
  if (upcoming.length === 0) {
    return <Notice title="No hay cuotas por venir">Aquí aparecerán las compras en cuotas, por cierre.</Notice>
  }
  return (
    <ul className="divide-y divide-rule">
      {upcoming.map((period) => (
        <li key={period.closingOn} className="py-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-medium">Cierre del {formatFullDay(period.closingOn)}</p>
            <Amount value={period.total} className="font-semibold" />
          </div>
          <p className="text-ink-soft text-sm">
            {period.dueOn ? `Vence el ${formatFullDay(period.dueOn)}.` : 'Vencimiento sin dato.'}
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {period.installments.map((item) => (
              <li key={item.entryId} className="flex flex-wrap justify-between gap-2">
                <Link href={`/movimientos/${item.entryId}`} className="entry-link min-w-0 break-words">
                  {item.description}, cuota {item.number} de {item.count}
                </Link>
                <Amount value={item.amount} />
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  )
}

export default async function CardPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: SearchParams
}) {
  const configuringLimit = first((await searchParams).editar) === 'cupo'
  const session = getSession()
  const id = AccountIdSchema.safeParse((await params).id)
  if (!session || !id.success) notFound()
  const cards = await readCards(id.data, { cards: session.cards })
  if (!cards.ok) {
    if (cards.error.code === 'not_found') notFound()
    return (
      <>
        <PageHeader title="Tarjeta" />
        <LoadError />
      </>
    )
  }
  const [card] = cards.value
  if (!card) notFound()
  const today = civilDate(new Date())
  const open = card.status === 'open'
  const unitLabel = card.terms?.creditLimit?.unit
  return (
    <>
      <Link href="/tarjetas" className={buttonStyles({ variant: 'quiet', className: '-ml-4 mb-2' })}>
        <ArrowLeft aria-hidden="true" className="size-4" />
        Volver a Tarjetas
      </Link>
      <PageHeader title={card.name} {...(card.institution ? { lead: card.institution } : {})}>
        <nav className="ml-auto flex min-w-0 flex-wrap justify-end gap-2" aria-label="Acciones de la tarjeta">
          {open ? (
            <Link
              href={`/registrar?tipo=pago&deuda=${card.accountId}`}
              className={buttonStyles({ variant: 'primary' })}
            >
              Registrar pago
            </Link>
          ) : null}
          <Link href={`/cuentas/${card.accountId}`} className={buttonStyles()}>
            Ver la cuenta
          </Link>
        </nav>
      </PageHeader>
      <div className="stack">
        <article aria-label="Resumen de la tarjeta" className="credit-panel">
          <CardFigures card={card} />
          {open ? (
            <div className="credit-actions bg-paper">
              <DetailDialog
                title="Cupo y fechas"
                trigger="Cupo y fechas"
                className={buttonStyles()}
                defaultOpen={configuringLimit}
              >
                <p className="mb-4 max-w-prose text-ink-soft text-sm">
                  Lo que dejes vacío queda como desconocido. Los cambios anteriores se conservan.
                </p>
                <ActionForm action={actions.setCardTerms} reference={randomUUID()} submitLabel="Guardar condiciones">
                  <input type="hidden" name="accountId" value={card.accountId} />
                  <AmountField
                    label={unitLabel && unitLabel !== 'CLP' ? `Cupo total (${unitLabel})` : 'Cupo total'}
                    name="creditLimit"
                  />
                  <Field
                    label="Día de cierre"
                    name="closingDay"
                    inputMode="numeric"
                    defaultValue={card.terms?.closingDay ?? ''}
                  />
                  <Field
                    label="Día de vencimiento"
                    name="dueDay"
                    inputMode="numeric"
                    defaultValue={card.terms?.dueDay ?? ''}
                  />
                  <Field label="Rige desde" name="effectiveFrom" type="date" defaultValue={today} required />
                </ActionForm>
                {card.terms?.creditLimit ? (
                  <p className="mt-3 text-ink-soft text-sm">
                    Cupo vigente: <Amount value={card.terms.creditLimit} />. Escríbelo de nuevo para conservarlo.
                  </p>
                ) : null}
              </DetailDialog>
            </div>
          ) : null}
        </article>
        <SectionPanel
          title="Último estado de cuenta"
          icon={FileText}
          action={
            open ? (
              <DetailDialog
                title="Registrar estado de cuenta"
                trigger="Registrar estado de cuenta"
                className={buttonStyles()}
              >
                <ActionForm
                  action={actions.recordStatement}
                  reference={randomUUID()}
                  submitLabel="Guardar estado de cuenta"
                >
                  <input type="hidden" name="accountId" value={card.accountId} />
                  <Field label="Fecha de cierre" name="closingOn" type="date" max={today} required />
                  <Field label="Fecha de vencimiento" name="dueOn" type="date" required />
                  <AmountField label="Total facturado" name="total" required />
                  <AmountField label="Pago mínimo" name="minimum" hint="Opcional." />
                </ActionForm>
              </DetailDialog>
            ) : null
          }
        >
          {card.statement ? (
            <>
              <StatementFacts statement={card.statement} />
              <ClosingPayments payments={card.statement.onClosing} />
            </>
          ) : (
            <Notice title="Todavía no registras un estado de cuenta">
              Sin él no se puede saber cuánto está facturado.
            </Notice>
          )}
        </SectionPanel>
        <SectionPanel title="Cuotas por venir" icon={CalendarDays}>
          <Upcoming upcoming={card.upcoming} />
        </SectionPanel>
      </div>
    </>
  )
}
