'use client'

import { useState } from 'react'
import { formatFullDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import type { Money } from '@/contracts'

type Purchase = {
  key: string
  description: string
  occurredOn: string
  accountId: string
  account: string
  category: string
  amount: Money
}

export function BatchSelection({ purchases }: { purchases: Purchase[] }) {
  const [excluded, setExcluded] = useState<string[]>([])
  const selected = purchases.filter(({ key }) => !excluded.includes(key))
  const totals = new Map<string, { account: string; amount: Money }>()
  for (const { accountId, account, amount } of selected) {
    const key = `${accountId}:${amount.unit}`
    const total = BigInt(totals.get(key)?.amount.minor ?? '0') + BigInt(amount.minor)
    totals.set(key, { account, amount: { ...amount, minor: total.toString() } })
  }
  return (
    <>
      <fieldset className="field-wide divide-y divide-rule">
        <legend className="mb-2 text-ink-soft text-sm">Selecciona las compras que quieres registrar.</legend>
        {purchases.map(({ key, description, occurredOn, account, category, amount }) => (
          <label className="check-row flex-wrap justify-between gap-x-4 gap-y-2 py-3" key={key}>
            <span className="flex min-w-0 items-start gap-3">
              <input
                type="checkbox"
                name="selection"
                value={key}
                defaultChecked
                onChange={(event) => {
                  const checked = event.currentTarget.checked
                  setExcluded((current) => (checked ? current.filter((item) => item !== key) : [...current, key]))
                }}
              />
              <span className="min-w-0">
                <span className="block break-words font-medium">{description}</span>
                <span className="text-ink-soft text-sm">
                  {formatFullDay(occurredOn)}, {account}. {category}
                </span>
              </span>
            </span>
            <Amount value={amount} />
          </label>
        ))}
      </fieldset>
      <div className="field-wide rounded-lg bg-paper p-4" aria-live="polite">
        <p className="font-medium">
          {selected.length} {selected.length === 1 ? 'compra seleccionada' : 'compras seleccionadas'}
        </p>
        <dl>
          {[...totals].map(([key, { account, amount }]) => (
            <div key={key} className="mt-2 flex flex-wrap justify-between gap-x-4 text-sm">
              <dt>
                {account} ({amount.unit})
              </dt>
              <dd>
                <Amount value={amount} />
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <label className="check-row field-wide">
        <input type="checkbox" name="confirm" value="yes" required disabled={!selected.length} />
        Revisé las compras seleccionadas y quiero registrarlas en las cuentas indicadas.
      </label>
    </>
  )
}
