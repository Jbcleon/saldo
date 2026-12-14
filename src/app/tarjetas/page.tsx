import type { Metadata } from 'next'
import Link from 'next/link'
import { readCards } from '@/application/cards'
import type { SaldoSession } from '@/application/ports'
import { AccountList } from '@/components/accounts/account-list'
import { CardFigures } from '@/components/cards/card-figures'
import { buttonStyles } from '@/components/ui/button'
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
      <PageHeader title="Tarjetas y financiamiento" lead="Deuda, facturación y cuotas. El cupo no es dinero tuyo.">
        <Link href="/registrar?tipo=pago" className={buttonStyles()}>
          Registrar un pago
        </Link>
      </PageHeader>
      <div className="stack">
        {cards.value.length === 0 ? (
          <Notice title="Todavía no tienes tarjetas">
            <Link href="/cuentas/nueva" className="text-brand underline underline-offset-4">
              Agregar una cuenta de tipo tarjeta de crédito
            </Link>
          </Notice>
        ) : (
          cards.value.map((card) => (
            <Section
              key={card.accountId}
              title={card.name}
              action={
                <Link href={`/tarjetas/${card.accountId}`} className={buttonStyles({ variant: 'quiet' })}>
                  Ver y administrar
                </Link>
              }
            >
              <CardFigures card={card} />
            </Section>
          ))
        )}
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
      <PageHeader title="Tarjetas y financiamiento" lead="Deuda registrada, separada de tu dinero disponible." />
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
