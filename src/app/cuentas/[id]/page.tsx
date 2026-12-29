import { randomUUID } from 'node:crypto'
import { Activity, Settings2, Wallet } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { civilDate } from '@/application/dates'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field } from '@/components/forms/fields'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { formatFullDay, PRODUCT_LABEL } from '@/components/ui/format'
import { Measured } from '@/components/ui/money'
import { PageHeader } from '@/components/ui/page-header'
import { SectionPanel } from '@/components/ui/section-panel'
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
      />
      <div className="stack">
        <SectionPanel title="Saldo" icon={Wallet}>
          <Measured value={account.balance} className="portfolio-amount" />
          <p className="mt-3 text-ink-soft text-sm">
            {closedOn
              ? `Cuenta cerrada el ${formatFullDay(closedOn)}.`
              : cut
                ? `Último corte: ${formatFullDay(cut.through)}.`
                : `Abierta el ${formatFullDay(openedOn)}.`}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link href={`/movimientos?accountId=${account.id}`} className={buttonStyles()}>
              <Activity aria-hidden="true" className="size-4 shrink-0" />
              Ver movimientos
            </Link>
            {supportsCut && cuts?.ok ? (
              <DetailDialog title="Saldo de corte" trigger="Ajustar saldo" className={buttonStyles()}>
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
              </DetailDialog>
            ) : null}
          </div>
        </SectionPanel>
        {open && !openingKnown ? (
          <SectionPanel title="Registrar saldo inicial" icon={Wallet}>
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
          </SectionPanel>
        ) : null}
        <SectionPanel title="Administrar cuenta" icon={Settings2}>
          {open ? (
            <p className="mb-3 text-ink-soft text-sm">
              Ajustar saldo registra un corte. Cerrar conserva el historial. Eliminar borra la cuenta y su actividad
              aislada.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {open ? (
              <DetailDialog title="Cerrar cuenta" trigger="Cerrar cuenta" className={buttonStyles()}>
                <p className="mb-4 max-w-prose text-ink-soft text-sm">
                  Para cerrar la cuenta, su saldo debe estar en cero. El historial queda disponible.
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
                    defaultValue={today}
                    max={today}
                    required
                  />
                  <label className="check-row field-wide">
                    <input type="checkbox" name="confirm" required />
                    Confirmo que quiero cerrarla: no se puede reabrir
                  </label>
                </ActionForm>
              </DetailDialog>
            ) : null}
            <DetailDialog
              title="Eliminar cuenta"
              trigger="Eliminar cuenta"
              className={buttonStyles({ className: 'text-negative' })}
            >
              <p className="mb-4 text-ink-soft text-sm">
                Se eliminarán la cuenta y sus movimientos propios, incluido el saldo inicial y los cortes. Los
                movimientos compartidos con otra cuenta o vinculados a una importación impiden eliminarla.
              </p>
              <ActionForm
                action={actions.deleteIsolatedAccount}
                reference={randomUUID()}
                submitLabel="Eliminar definitivamente"
              >
                <input type="hidden" name="accountId" value={account.id} />
                <label className="check-row field-wide">
                  <input type="checkbox" name="confirm" required />
                  Confirmo que quiero eliminar esta cuenta.
                </label>
              </ActionForm>
            </DetailDialog>
          </div>
        </SectionPanel>
      </div>
    </>
  )
}
