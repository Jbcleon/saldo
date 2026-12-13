import type { Metadata } from 'next'
import { AccountList } from '@/components/accounts/account-list'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { PRODUCT_CLASS } from '@/contracts'
import { getMode, getReader, type SearchParams } from '../_data/reader'

export const metadata: Metadata = { title: 'Tarjetas y financiamiento' }

export default async function CardsPage({ searchParams }: { searchParams: SearchParams }) {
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
            <AccountList accounts={debts} detailed={getMode() === 'local'} />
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
