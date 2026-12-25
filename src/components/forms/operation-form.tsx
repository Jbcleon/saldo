import { randomUUID } from 'node:crypto'
import { type AccountSummary, type Category, PRODUCT_CLASS } from '@/contracts'
import { ActionForm } from './action-form'
import { AmountField, Field, Select } from './fields'
import type { FormState } from './state'

export const OPERATION_TYPES = {
  gasto: { type: 'expense', label: 'Gasto' },
  ingreso: { type: 'income', label: 'Ingreso' },
  transferencia: { type: 'own_transfer', label: 'Transferencia' },
  pago: { type: 'debt_payment', label: 'Pago de deuda' },
} as const
export type OperationKind = keyof typeof OPERATION_TYPES

const isDebt = (account: AccountSummary) => PRODUCT_CLASS[account.productKind] === 'liability'

export function AccountOptions({ accounts }: { accounts: AccountSummary[] }) {
  return (
    <>
      <option value="">Elige una cuenta</option>
      {accounts.map((account) => (
        <option key={account.id} value={account.id}>
          {account.name} ({account.unit === 'CLF' ? 'UF' : account.unit})
        </option>
      ))}
    </>
  )
}

export const categoryLabel = (category: Category, all: Category[]) => {
  const parent = all.find((candidate) => candidate.id === category.parentId)
  return parent ? `${parent.name}, ${category.name}` : category.name
}

export function OperationForm({
  kind,
  accounts,
  categories,
  today,
  action,
  debtId,
}: {
  debtId?: string | undefined
  kind: OperationKind
  accounts: AccountSummary[]
  categories: Category[]
  today: string
  action: (previous: FormState, form: FormData) => Promise<FormState>
}) {
  const { type, label } = OPERATION_TYPES[kind]
  const moves = type === 'own_transfer' || type === 'debt_payment'
  const foreign = accounts.some((account) => account.unit !== 'CLP')
  const assets = accounts.filter((account) => !isDebt(account))
  return (
    <ActionForm key={kind} action={action} reference={randomUUID()} submitLabel={`Registrar ${label.toLowerCase()}`}>
      <input type="hidden" name="type" value={type} />
      {moves ? (
        <>
          <Select label="Desde" name="fromAccountId" required>
            <AccountOptions accounts={assets} />
          </Select>
          <Select
            label={type === 'debt_payment' ? 'Deuda que pagas' : 'Hacia'}
            name="toAccountId"
            required
            defaultValue={type === 'debt_payment' ? debtId : undefined}
          >
            <AccountOptions accounts={type === 'debt_payment' ? accounts.filter(isDebt) : assets} />
          </Select>
          <AmountField label="Monto que sale" name="amountOut" required />
          <AmountField label="Monto que llega" name="amountIn" hint="Solo si las cuentas tienen monedas distintas." />
          <AmountField label="Comisión" name="fee" hint="Opcional, en la moneda de origen." />
        </>
      ) : (
        <>
          <Select label="Cuenta" name="accountId" required>
            <AccountOptions accounts={accounts} />
          </Select>
          <AmountField label="Monto" name="amount" required />
          <Select label="Categoría" name="category" hint="Opcional.">
            <option value="">Sin categoría</option>
            {categories
              .filter((category) => !category.archived)
              .map((category) => (
                <option key={category.id} value={category.id}>
                  {categoryLabel(category, categories)}
                </option>
              ))}
          </Select>
        </>
      )}
      {type === 'expense' && accounts.some((account) => account.productKind === 'credit_card') ? (
        <>
          <Field
            label="Cuotas sin interés"
            name="installments"
            inputMode="numeric"
            hint="Solo con tarjeta de crédito. Vacío es una sola."
          />
          <Field
            label="Primer cierre"
            name="firstClosingOn"
            type="date"
            hint="Opcional. Se propone según la tarjeta."
          />
        </>
      ) : null}
      <Field label="Descripción" name="description" maxLength={120} required />
      <Field label="Fecha" name="occurredOn" type="date" defaultValue={today} max={today} required />
      <details className="field-wide">
        <summary className="disclosure-trigger">Opciones adicionales</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <Field
            label="Fecha contable"
            name="postedOn"
            type="date"
            max={today}
            hint="Opcional. Si la omites, es la misma."
          />
          {foreign ? (
            moves ? (
              <>
                <AmountField
                  label="Tasa de origen en pesos"
                  name="rateFrom"
                  hint="Opcional. Solo si tienes la tasa real."
                />
                <AmountField
                  label="Tasa de destino en pesos"
                  name="rateTo"
                  hint="Opcional. Solo si tienes la tasa real."
                />
                <Field
                  label="Comprobante del cambio"
                  name="receipt"
                  maxLength={120}
                  hint="Opcional, entre pesos y otra moneda: fija la tasa con los dos importes."
                />
              </>
            ) : (
              <AmountField label="Tasa en pesos" name="rate" hint="Opcional. Solo si tienes la tasa real." />
            )
          ) : null}
        </div>
      </details>
    </ActionForm>
  )
}
