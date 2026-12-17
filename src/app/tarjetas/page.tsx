import { CreditCard } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { readCards } from '@/application/cards'
import type { SaldoSession } from '@/application/ports'
import { AccountList } from '@/components/accounts/account-list'
import { CardFigures } from '@/components/cards/card-figures'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { formatDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { PRODUCT_CLASS } from '@/contracts'
import { planningOf } from '../_data/planning'
import { getReader, getSession, type SearchParams } from '../_data/reader'

export const metadata: Metadata = { title: 'Tarjetas y financiamiento' }

async function LocalCards({ session }: { session: SaldoSession }) {
  const [cards, accounts] = await Promise.all([readCards(null, { cards: session.cards }), session.reader.accounts()])
  if (!cards.ok || !accounts.ok) {
    return (
      <>
        <PageHeader title="Tarjetas y financiamiento" />
        <LoadError />
      </>
    )
  }
  const loans = accounts.value.filter(
    (a) => a.productKind !== 'credit_card' && PRODUCT_CLASS[a.productKind] === 'liability',
  )
  return (
    <>
      <PageHeader title="Tarjetas y financiamiento">
        <Link href="/registrar?tipo=pago" className={buttonStyles()}>
          Registrar un pago
        </Link>
      </PageHeader>
      <div className="stack">
        <div className="cards-grid">
          {cards.value.length === 0 ? (
            <Notice title="Todavía no tienes tarjetas">
              <Link href="/cuentas/nueva" className="text-brand underline underline-offset-4">
                Agregar una cuenta de tipo tarjeta de crédito
              </Link>
            </Notice>
          ) : (
            cards.value.map((card) => (
              <article key={card.accountId} className="credit-panel">
                <header className="credit-identity">
                  <div>
                    <h2>{card.name}</h2>
                    {card.status === 'closed' ? <p>Cerrada</p> : null}
                    {card.institution ? <p>{card.institution}</p> : null}
                  </div>
                  <CreditCard aria-hidden="true" className="size-7 shrink-0" />
                </header>
                <CardFigures card={card} />
                <div className="credit-actions">
                  {card.status === 'open' ? (
                    <Link
                      href={`/registrar?tipo=pago&deuda=${card.accountId}`}
                      className={buttonStyles({ variant: 'primary' })}
                    >
                      Registrar pago
                    </Link>
                  ) : null}
                  <Link href={`/tarjetas/${card.accountId}`} className={buttonStyles()}>
                    Administrar
                  </Link>
                  <DetailDialog
                    title={`Próximos pagos de ${card.name}`}
                    trigger="Calendario de pagos"
                    className="detail-summary"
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
                              Cierre {formatDay(period.closingOn)} · {period.installments.length} cuotas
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
          <Section title="Otras deudas">
            <AccountList accounts={loans} detailed />
            {planningOf(session) ? (
              <ul className="mt-2">
                {loans.map((loan) => (
                  <li key={loan.id}>
                    <Link href={`/tarjetas/credito/${loan.id}`} className={buttonStyles({ variant: 'quiet' })}>
                      Cuotas de {loan.name}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </Section>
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
        <Section title="Deudas registradas">
          {debts.length > 0 ? (
            <AccountList accounts={debts} />
          ) : (
            <Notice title="No hay tarjetas ni créditos registrados">Aparecerán aquí con su deuda.</Notice>
          )}
        </Section>
        <div className="debt-note">
          <Notice title="Cupos, facturas y cuotas aún no disponibles">
            Saldo todavía no calcula cupos, estados de cuenta, cuotas ni intereses. Revisa esos datos con tu emisor.
          </Notice>
        </div>
      </div>
    </>
  )
}
