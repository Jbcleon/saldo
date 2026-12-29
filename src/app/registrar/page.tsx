import type { Metadata } from 'next'
import Link from 'next/link'
import { civilDate } from '@/application/dates'
import { OPERATION_TYPES, OperationForm, type OperationKind } from '@/components/forms/operation-form'
import { buttonStyles } from '@/components/ui/button'
import { cn } from '@/components/ui/cn'
import { PageHeader } from '@/components/ui/page-header'
import { LoadError, Notice } from '@/components/ui/states'
import { Unavailable } from '@/components/ui/unavailable'
import { first, getSession, type SearchParams } from '../_data/reader'
import * as actions from '../_forms/actions'
import { TypeNav } from './type-nav'

export const metadata: Metadata = { title: 'Registrar' }

export default async function RegisterPage({ searchParams }: { searchParams: SearchParams }) {
  const session = getSession()
  if (!session) {
    return (
      <Unavailable
        title="Registrar o importar"
        meanwhile="Todavía no se puede guardar nada. Esta demostración es de solo lectura."
        planned={['Registrar un gasto, ingreso o transferencia.', 'Importar una cartola con vista previa.']}
      />
    )
  }
  const params = await searchParams
  const requested = first(params.tipo)
  const kind: OperationKind = requested && requested in OPERATION_TYPES ? (requested as OperationKind) : 'gasto'
  const [accounts, categories] = await Promise.all([session.reader.accounts(), session.categories.list()])
  if (!accounts.ok || !categories.ok) {
    return (
      <>
        <PageHeader title="Registrar" />
        <LoadError />
      </>
    )
  }
  const open = accounts.value.filter((account) => account.status === 'open')
  return (
    <>
      <PageHeader title="Registrar" />
      {open.length === 0 ? (
        <Notice title="Primero necesitas una cuenta">
          <Link href="/cuentas/nueva" className={cn(buttonStyles({ variant: 'primary' }), 'mt-2')}>
            Agregar cuenta
          </Link>
        </Notice>
      ) : (
        <>
          <TypeNav current={kind} choices={Object.entries(OPERATION_TYPES)} />
          <OperationForm
            kind={kind}
            debtId={open.find((account) => account.id === first(params.deuda))?.id}
            accounts={open}
            categories={categories.value}
            today={civilDate(new Date())}
            action={actions.createOperation}
          />
        </>
      )}
    </>
  )
}
