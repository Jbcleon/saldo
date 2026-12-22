'use client'

import { useState } from 'react'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field, Select } from '@/components/forms/fields'
import { PRODUCT_LABEL } from '@/components/ui/format'
import { PRODUCT_KINDS, UNIT_CODES } from '@/contracts'
import { openAccount } from '../../_forms/actions'

export function NewAccountForm({ reference, today }: { reference: string; today: string }) {
  const [currency, setCurrency] = useState('CLP')
  const [knowsBalance, setKnowsBalance] = useState(true)

  function resetFields() {
    setCurrency('CLP')
    setKnowsBalance(true)
  }

  return (
    <ActionForm action={openAccount} reference={reference} submitLabel="Crear cuenta" onReset={resetFields}>
      <Field label="Nombre" name="name" maxLength={120} required />
      <Field label="Institución" name="institution" maxLength={120} hint="Opcional." />
      <Select label="Tipo" name="productKind" required>
        {PRODUCT_KINDS.map((kind) => (
          <option key={kind} value={kind}>
            {PRODUCT_LABEL[kind]}
          </option>
        ))}
      </Select>
      <Select
        label="Moneda"
        name="unit"
        defaultValue="CLP"
        onChange={(event) => setCurrency(event.target.value)}
        required
      >
        {UNIT_CODES.map((unit) => (
          <option key={unit} value={unit}>
            {unit === 'CLF' ? 'UF' : unit}
          </option>
        ))}
      </Select>
      <Select
        label="Saldo inicial"
        name="balanceState"
        defaultValue="known"
        onChange={(event) => setKnowsBalance(event.target.value === 'known')}
      >
        <option value="known">Lo conozco</option>
        <option value="unknown">No lo conozco todavía</option>
      </Select>
      {knowsBalance && (
        <AmountField label="Cuánto" name="openingBalance" hint="Lo que tienes o lo que debes. Cero es válido." />
      )}
      <Field
        label="Fecha de apertura"
        name="openedOn"
        type="date"
        defaultValue={today}
        max={today}
        {...(knowsBalance ? { hint: 'Fecha a la que corresponde el saldo inicial.' } : {})}
        required
      />
      {knowsBalance && currency !== 'CLP' && currency !== 'CLF' && (
        <AmountField
          label="Tasa en pesos"
          name="rate"
          hint="Opcional. Cuánto vale en pesos una unidad de esta moneda en esa fecha."
        />
      )}
    </ActionForm>
  )
}
