'use client'

import { useState } from 'react'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field, Select } from '@/components/forms/fields'
import { PRODUCT_LABEL } from '@/components/ui/format'
import { PRODUCT_KINDS, type ProductKind, UNIT_CODES } from '@/contracts'
import { openAccount } from '../../_forms/actions'

export function NewAccountForm({
  reference,
  today,
  initialProduct,
}: {
  reference: string
  today: string
  initialProduct: ProductKind
}) {
  const [product, setProduct] = useState<string>(initialProduct)
  const [openedOn, setOpenedOn] = useState(today)
  const card = product === 'credit_card'
  const [currency, setCurrency] = useState('CLP')
  const [knowsBalance, setKnowsBalance] = useState(true)

  function resetFields() {
    setProduct(initialProduct)
    setCurrency('CLP')
    setKnowsBalance(true)
    setOpenedOn(today)
  }

  return (
    <ActionForm
      action={openAccount}
      reference={reference}
      submitLabel={initialProduct === 'credit_card' && card ? 'Crear tarjeta' : 'Crear cuenta'}
      onReset={resetFields}
    >
      <Field label="Nombre" name="name" maxLength={120} required />
      <Field label="Institución" name="institution" maxLength={120} hint="Opcional." />
      <Select
        label="Tipo"
        name="productKind"
        value={product}
        onChange={(event) => setProduct(event.target.value)}
        required
      >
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
        value={openedOn}
        onChange={(event) => setOpenedOn(event.currentTarget.value)}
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
      <p className="field-wide rounded-lg bg-paper p-3 text-sm">
        Apertura {openedOn || 'sin fecha'} en {currency === 'CLF' ? 'UF' : currency}.{' '}
        {card ? 'Deuda inicial' : 'Saldo inicial'}{' '}
        {knowsBalance ? 'según el importe indicado' : 'pendiente de registrar'}.
      </p>
    </ActionForm>
  )
}
