import { randomUUID } from 'node:crypto'
import { type AccountSummary, PRODUCT_CLASS } from '@/contracts'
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

export function OperationForm({
  kind,
  accounts,
  today,
  action,
}: {
  kind: OperationKind
  accounts: AccountSummary[]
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
          <Select label={type === 'debt_payment' ? 'Deuda que pagas' : 'Hacia'} name="toAccountId" required>
            <AccountOptions accounts={type === 'debt_payment' ? accounts.filter(isDebt) : assets} />
          </Select>
          <AmountField label="Importe que sale" name="amountOut" required />
          <AmountField label="Importe que llega" name="amountIn" hint="Solo si las cuentas tienen monedas distintas." />
          <AmountField label="Comisión" name="fee" hint="Opcional, en la moneda de origen." />
        </>
      ) : (
        <>
          <Select label="Cuenta" name="accountId" required>
            <AccountOptions accounts={accounts} />
          </Select>
          <AmountField label="Importe" name="amount" required />
        </>
      )}
      <Field label="Descripción" name="description" maxLength={120} required />
      <Field label="Fecha" name="occurredOn" type="date" defaultValue={today} required />
      <Field label="Fecha contable" name="postedOn" type="date" hint="Opcional. Si la omites, es la misma fecha." />
      {foreign ? (
        moves ? (
          <>
            <AmountField
              label="Tasa de origen en pesos"
              name="rateFrom"
              hint="Opcional. Solo si tienes la tasa real."
            />
            <AmountField label="Tasa de destino en pesos" name="rateTo" hint="Opcional. Solo si tienes la tasa real." />
          </>
        ) : (
          <AmountField label="Tasa en pesos" name="rate" hint="Opcional. Solo si tienes la tasa real." />
        )
      ) : null}
    </ActionForm>
  )
}
