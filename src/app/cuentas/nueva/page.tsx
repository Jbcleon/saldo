import { randomUUID } from 'node:crypto'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { civilDate } from '@/application/dates'
import { PageHeader } from '@/components/ui/page-header'
import { getSession } from '../../_data/reader'
import { NewAccountForm } from './form'

export const metadata: Metadata = { title: 'Agregar cuenta' }

export default function NewAccountPage() {
  if (!getSession()) notFound()
  return (
    <>
      <PageHeader title="Agregar cuenta" />
      <NewAccountForm reference={randomUUID()} today={civilDate(new Date())} />
    </>
  )
}
