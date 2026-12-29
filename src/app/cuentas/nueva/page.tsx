import { randomUUID } from 'node:crypto'
import { ArrowLeft } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { civilDate } from '@/application/dates'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { PRODUCT_KINDS } from '@/contracts'
import { first, getSession, type SearchParams } from '../../_data/reader'
import { NewAccountForm } from './form'

async function addingCard(searchParams: SearchParams) {
  return first((await searchParams).tipo) === 'tarjeta'
}

export async function generateMetadata({ searchParams }: { searchParams: SearchParams }): Promise<Metadata> {
  return { title: (await addingCard(searchParams)) ? 'Agregar tarjeta' : 'Agregar cuenta' }
}

export default async function NewAccountPage({ searchParams }: { searchParams: SearchParams }) {
  if (!getSession()) notFound()
  const card = await addingCard(searchParams)
  return (
    <>
      <Link
        href={card ? '/tarjetas' : '/cuentas'}
        className={buttonStyles({ variant: 'quiet', className: '-ml-4 mb-2' })}
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        {card ? 'Volver a Tarjetas' : 'Volver a Cuentas'}
      </Link>
      <PageHeader title={card ? 'Agregar tarjeta' : 'Agregar cuenta'} />
      <NewAccountForm
        key={card ? 'tarjeta' : 'cuenta'}
        reference={randomUUID()}
        today={civilDate(new Date())}
        initialProduct={card ? 'credit_card' : PRODUCT_KINDS[0]}
      />
    </>
  )
}
