import { randomUUID } from 'node:crypto'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { civilDate } from '@/application/dates'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field, Select } from '@/components/forms/fields'
import { PRODUCT_LABEL } from '@/components/ui/format'
import { PageHeader } from '@/components/ui/page-header'
import { PRODUCT_KINDS, UNIT_CODES } from '@/contracts'
import { getSession } from '../../_data/reader'
import * as actions from '../../_forms/actions'

export const metadata: Metadata = { title: 'Agregar cuenta' }

export default function NewAccountPage() {
  if (!getSession()) notFound()
  return (
    <>
      <PageHeader title="Agregar cuenta" lead="Parte desde su saldo inicial, o déjalo como desconocido." />
      <ActionForm action={actions.openAccount} reference={randomUUID()} submitLabel="Crear cuenta">
        <Field label="Nombre" name="name" maxLength={120} required />
        <Field label="Institución" name="institution" maxLength={120} hint="Opcional." />
        <Select label="Tipo" name="productKind" required>
          {PRODUCT_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {PRODUCT_LABEL[kind]}
            </option>
          ))}
        </Select>
        <Select label="Moneda" name="unit" required>
          {UNIT_CODES.map((unit) => (
            <option key={unit} value={unit}>
              {unit === 'CLF' ? 'UF' : unit}
            </option>
          ))}
        </Select>
        <Select label="Saldo inicial" name="balanceState">
          <option value="known">Lo conozco</option>
          <option value="unknown">No lo conozco todavía</option>
        </Select>
        <AmountField
          label="Cuánto"
          name="openingBalance"
          hint="Lo que tienes o lo que debes. Cero es válido. Se ignora si no lo conoces."
        />
        <Field
          label="A la fecha"
          name="openedOn"
          type="date"
          defaultValue={civilDate(new Date())}
          max={civilDate(new Date())}
          required
        />
        <AmountField
          label="Tasa en pesos"
          name="rate"
          hint="Opcional. Solo para otra moneda y si tienes la tasa real."
        />
      </ActionForm>
    </>
  )
}
