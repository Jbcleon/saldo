'use client'

import { useState } from 'react'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field, Select } from '@/components/forms/fields'
import { PRODUCT_LABEL } from '@/components/ui/format'
import { PRODUCT_KINDS, UNIT_CODES } from '@/contracts'
import { openAccount } from '../../_forms/actions'

export function NewAccountForm({ reference, today }: { reference: string; today: string }) {
  const [product, setProduct] = useState<string>(PRODUCT_KINDS[0])
  const card = product === 'credit_card'
  const [currency, setCurrency] = useState('CLP')
  const [knowsBalance, setKnowsBalance] = useState(true)

  function resetFields() {
    setProduct(PRODUCT_KINDS[0])
    setCurrency('CLP')
    setKnowsBalance(true)
  }

  return (
    <ActionForm action={openAccount} reference={reference} submitLabel="Crear cuenta" onReset={resetFields}>
      <Field label="Nombre" name="name" maxLength={120} required />
      <Field label="Institución" name="institution" maxLength={120} hint="Opcional." />
      <Select label="Tipo" name="productKind" onChange={(event) => setProduct(event.target.value)} required>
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
        label={card ? 'Cupo usado al inicio' : 'Saldo inicial'}
        name="balanceState"
        defaultValue="known"
        onChange={(event) => setKnowsBalance(event.target.value === 'known')}
      >
        <option value="known">Lo conozco</option>
        <option value="unknown">No lo conozco todavía</option>
      </Select>
      {knowsBalance && (
        <AmountField
          label={card ? 'Cupo usado' : 'Saldo inicial en la cuenta'}
          name="openingBalance"
          hint={
            card ? 'Es lo que ya debes. Escribe cero si aún no la has usado.' : 'El saldo de esa fecha. Cero es válido.'
          }
        />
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
      {card ? (
        <p className="field-wide text-ink-soft text-sm">Después de crear la tarjeta podrás registrar su cupo total.</p>
      ) : null}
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
