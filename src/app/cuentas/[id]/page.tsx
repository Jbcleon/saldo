import { randomUUID } from 'node:crypto'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { civilDate } from '@/application/dates'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field } from '@/components/forms/fields'
import { buttonStyles } from '@/components/ui/button'
import { formatFullDay, PRODUCT_LABEL } from '@/components/ui/format'
import { Measured } from '@/components/ui/money'
import { PageHeader, Section } from '@/components/ui/page-header'
import { LoadError } from '@/components/ui/states'
import { AccountIdSchema } from '@/contracts'
import { getSession } from '../../_data/reader'
import * as actions from '../../_forms/actions'

export const metadata: Metadata = { title: 'Cuenta' }

export default async function AccountPage({ params }: { params: Promise<{ id: string }> }) {
  const session = getSession()
  const id = AccountIdSchema.safeParse((await params).id)
  if (!session || !id.success) notFound()
  const detail = await session.reader.account(id.data)
  if (!detail.ok) {
    if (detail.error.code === 'not_found') notFound()
    return (
      <>
        <PageHeader title="Cuenta" />
        <LoadError />
      </>
    )
  }
  const { account, openedOn, closedOn, openingKnown } = detail.value
  const today = civilDate(new Date())
  const open = account.status === 'open'
  const supportsCut =
    open &&
    openingKnown &&
    account.unit === 'CLP' &&
    ['checking', 'demand', 'savings', 'cash'].includes(account.productKind)
  const cuts = supportsCut ? await session.reader.balanceCuts() : null
  const cut = cuts?.ok ? cuts.value.find(({ accountId }) => accountId === account.id) : undefined
  return (
    <>
      <PageHeader
        title={account.name}
        lead={[PRODUCT_LABEL[account.productKind], account.institution].filter(Boolean).join(', ')}
      >
        <Link href={`/movimientos?accountId=${account.id}`} className={buttonStyles()}>
          Ver movimientos
        </Link>
      </PageHeader>
      <div className="stack">
        <div>
          <p className="mb-2 text-ink-soft">Saldo</p>
          <Measured value={account.balance} className="portfolio-amount" />
          <p className="mt-3 text-ink-soft text-sm">
            Abierta el {formatFullDay(openedOn)}
            {closedOn ? `, cerrada el ${formatFullDay(closedOn)}` : ''}.
          </p>
        </div>
        {open && !openingKnown ? (
          <Section title="Registrar saldo inicial">
            <ActionForm action={actions.recordOpening} reference={randomUUID()} submitLabel="Guardar saldo inicial">
              <input type="hidden" name="accountId" value={account.id} />
              <input type="hidden" name="openedOn" value={openedOn} />
              <AmountField
                label={`Saldo al ${formatFullDay(openedOn)}`}
                name="openingBalance"
                hint="El de la fecha de apertura, no el actual. Cero es válido."
                required
              />
              {account.unit === 'CLP' ? null : (
                <AmountField label="Tasa en pesos" name="rate" hint="Opcional. Solo si tienes la tasa real." />
              )}
              <label className="check-row field-wide">
                <input type="checkbox" name="confirm" />
                Si el saldo era cero, confirmo que lo sé: no se puede deshacer
              </label>
            </ActionForm>
          </Section>
        ) : null}
        {supportsCut && cuts?.ok ? (
          <Section title="Saldo de corte">
            <ActionForm
              action={actions.recordBalanceCut}
              reference={randomUUID()}
              submitLabel="Registrar saldo de corte"
            >
              <input type="hidden" name="accountId" value={account.id} />
              <AmountField label="Saldo observado en pesos" name="balance" required />
              <Field
                label="Fecha de corte"
                name="through"
                type="date"
                defaultValue={today}
                min={cut?.through ?? openedOn}
                max={today}
                required
              />
              <label className="check-row field-wide">
                <input type="checkbox" name="confirm" required />
                El saldo incluye todos los cargos y abonos hasta el final de ese día.
              </label>
            </ActionForm>
            {cut ? <p className="mt-4 text-ink-soft text-sm">Último corte: {formatFullDay(cut.through)}.</p> : null}
          </Section>
        ) : null}
        {open ? (
          <Section title="Cerrar cuenta">
            <p className="mb-4 max-w-prose text-ink-soft text-sm">
              Solo se puede cerrar con saldo conocido y en cero. Su historial se conserva y no admite movimientos
              nuevos.
            </p>
            <ActionForm
              action={actions.closeAccount}
              reference={randomUUID()}
              submitLabel="Cerrar cuenta"
              variant="secondary"
            >
              <input type="hidden" name="accountId" value={account.id} />
              <Field
                label="Fecha de cierre"
                name="closedOn"
                type="date"
                defaultValue={civilDate(new Date())}
                max={civilDate(new Date())}
                required
              />
              <label className="check-row field-wide">
                <input type="checkbox" name="confirm" required />
                Confirmo que quiero cerrarla: no se puede reabrir
              </label>
            </ActionForm>
          </Section>
        ) : null}
      </div>
    </>
  )
}
