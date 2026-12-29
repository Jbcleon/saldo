import { CalendarDays, ChevronRight, CreditCard, Landmark, type LucideIcon, Plus } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { readCards } from '@/application/cards'
import type { SaldoSession } from '@/application/ports'
import { AccountList } from '@/components/accounts/account-list'
import { CardFigures } from '@/components/cards/card-figures'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { formatDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { PRODUCT_CLASS } from '@/contracts'
import { planningOf } from '../_data/planning'
import { getReader, getSession, type SearchParams } from '../_data/reader'

export const metadata: Metadata = { title: 'Tarjetas y financiamiento' }

function CardsHeading({ canAdd, canPay = false }: { canAdd: boolean; canPay?: boolean }) {
  return (
    <PageHeader title="Tarjetas y financiamiento">
      {canAdd ? (
        <div className="flex flex-wrap gap-2">
          {canPay ? (
            <Link href="/registrar?tipo=pago" className={buttonStyles()}>
              Registrar un pago
            </Link>
          ) : null}
          <Link href="/cuentas/nueva?tipo=tarjeta" className={buttonStyles({ variant: 'primary' })}>
            <Plus aria-hidden="true" className="size-4 shrink-0" />
            Agregar tarjeta
          </Link>
        </div>
      ) : null}
    </PageHeader>
  )
}

function DebtPanel({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  return (
    <section className="min-w-0 overflow-hidden rounded-xl border border-rule bg-surface">
      <div className="flex items-center gap-3 border-rule border-b bg-paper p-4 sm:px-5">
        <Icon aria-hidden="true" className="size-5 shrink-0 text-brand" />
        <h2 className="font-medium text-lg">{title}</h2>
      </div>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  )
}

async function LocalCards({ session }: { session: SaldoSession }) {
  const [cards, accounts] = await Promise.all([readCards(null, { cards: session.cards }), session.reader.accounts()])
  if (!cards.ok || !accounts.ok) {
    return (
      <>
        <CardsHeading canAdd />
        <LoadError />
      </>
    )
  }
  const loans = accounts.value.filter(
    (a) => a.productKind !== 'credit_card' && PRODUCT_CLASS[a.productKind] === 'liability',
  )
  return (
    <>
      <CardsHeading canAdd canPay />
      <div className="stack">
        <div className="cards-grid">
          {cards.value.length === 0 ? (
            <DebtPanel title="Todavía no tienes tarjetas" icon={CreditCard}>
              <p className="text-ink-soft text-sm">
                Agrega una tarjeta de crédito para consultar su cupo, lo facturado y las próximas cuotas.
              </p>
            </DebtPanel>
          ) : (
            cards.value.map((card) => (
              <article key={card.accountId} className="credit-panel">
                <header className="credit-identity">
                  <div>
                    <h2>{card.name}</h2>
                    {card.status === 'closed' ? <p>Cerrada</p> : null}
                    {card.institution ? <p>{card.institution}</p> : null}
                  </div>
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-on-brand/12">
                    <CreditCard aria-hidden="true" className="size-5" />
                  </span>
                </header>
                <CardFigures card={card} showStatementStatus />
                <div className="credit-actions bg-paper">
                  {card.status === 'open' ? (
                    <Link href={`/registrar?tipo=pago&deuda=${card.accountId}`} className={buttonStyles()}>
                      Registrar pago
                    </Link>
                  ) : null}
                  <Link href={`/tarjetas/${card.accountId}`} className={buttonStyles({ variant: 'quiet' })}>
                    Administrar
                    <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
                  </Link>
                  <DetailDialog
                    title={`Próximos pagos de ${card.name}`}
                    trigger={
                      <>
                        <CalendarDays aria-hidden="true" className="size-4 shrink-0" />
                        Calendario de pagos
                      </>
                    }
                    className={buttonStyles({ variant: 'quiet' })}
                  >
                    {card.upcoming.length || (card.statement && BigInt(card.statement.outstanding.minor) > 0n) ? (
                      <ul className="divide-y divide-rule">
                        {card.statement && BigInt(card.statement.outstanding.minor) > 0n ? (
                          <li className="py-3">
                            <p className="font-medium">Facturado por pagar</p>
                            <div className="flex flex-wrap justify-between gap-2">
                              <span>Vence {formatDay(card.statement.dueOn)}</span>
                              <Amount value={card.statement.outstanding} />
                            </div>
                          </li>
                        ) : null}
                        {card.upcoming.map((period) => (
                          <li key={period.closingOn} className="py-3">
                            <div className="flex flex-wrap justify-between gap-2">
                              <span>{period.dueOn ? `Vence ${formatDay(period.dueOn)}` : 'Vencimiento sin dato'}</span>
                              <Amount value={period.total} />
                            </div>
                            <p className="text-ink-soft text-sm">
                              Cierre {formatDay(period.closingOn)}, {period.installments.length} cuotas
                            </p>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>No hay cuotas futuras registradas. No incluye pagos sin fecha conocida.</p>
                    )}
                  </DetailDialog>
                </div>
              </article>
            ))
          )}
        </div>
        {loans.length > 0 ? (
          <DebtPanel title="Otros financiamientos" icon={Landmark}>
            <AccountList accounts={loans} detailed />
            {planningOf(session) ? (
              <ul className="mt-3 space-y-1">
                {loans.map((loan) => (
                  <li key={loan.id}>
                    <Link href={`/tarjetas/credito/${loan.id}`} className={buttonStyles({ variant: 'quiet' })}>
                      <CalendarDays aria-hidden="true" className="size-4 shrink-0" />
                      Cuotas de {loan.name}
                      <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </DebtPanel>
        ) : null}
      </div>
    </>
  )
}

export default async function CardsPage({ searchParams }: { searchParams: SearchParams }) {
  const session = getSession()
  if (session) return <LocalCards session={session} />
  const accounts = await getReader(await searchParams).accounts()
  if (!accounts.ok) {
    return (
      <>
        <PageHeader title="Tarjetas y financiamiento" />
        <LoadError />
      </>
    )
  }
  const debts = accounts.value.filter((a) => PRODUCT_CLASS[a.productKind] === 'liability')
  return (
    <>
      <PageHeader title="Tarjetas y financiamiento" />
      <div className="debt-layout">
        <DebtPanel title="Deudas registradas" icon={Landmark}>
          {debts.length > 0 ? (
            <AccountList accounts={debts} />
          ) : (
            <Notice title="No hay tarjetas ni créditos registrados">Aparecerán aquí con su deuda.</Notice>
          )}
        </DebtPanel>
        <div className="debt-note">
          <Notice title="Cupos, facturas y cuotas aún no disponibles">
            Saldo todavía no calcula cupos, estados de cuenta, cuotas ni intereses. Revisa esos datos con tu emisor.
          </Notice>
        </div>
      </div>
    </>
  )
}
