import { randomUUID } from 'node:crypto'
import { Activity } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { civilDate } from '@/application/dates'
import { entryOptions } from '@/application/entries'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field, Select } from '@/components/forms/fields'
import { AccountOptions, categoryLabel } from '@/components/forms/operation-form'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { formatFullDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { PageHeader } from '@/components/ui/page-header'
import { SectionPanel } from '@/components/ui/section-panel'
import { LoadError, Notice } from '@/components/ui/states'
import {
  type AccountSummary,
  type Category,
  type EntryDetail,
  EntryIdSchema,
  type JournalEntry,
  type Money,
} from '@/contracts'
import { INSTITUTION_PROFILES } from '@/infrastructure/ingestion/catalog'
import { getSession } from '../../_data/reader'
import * as actions from '../../_forms/actions'
import { movementReturn } from '../return-to'

export const metadata: Metadata = { title: 'Movimiento' }

const KIND_LABEL: Record<JournalEntry['kind'], string> = {
  opening: 'Saldo inicial',
  expense: 'Gasto',
  income: 'Ingreso',
  own_transfer: 'Transferencia propia',
  debt_payment: 'Pago de deuda',
  refund: 'Devolución',
  reversal: 'Reversión',
}

type Classifying = { detail: EntryDetail; categories: Category[]; amount: Money }

function Classification({ detail, categories, amount }: Classifying) {
  const { entry, splits } = detail
  const active = categories.filter((c) => !c.archived || splits.some((s) => s.categoryId === c.id))
  if (active.length === 0) {
    return (
      <Notice title="Todavía no hay categorías">
        <Link href="/configuracion/categorias" className="text-brand underline underline-offset-4">
          Crear una categoría
        </Link>
      </Notice>
    )
  }
  const rows = Math.min(Math.max(splits.length + 1, 3), 50)
  return (
    <ActionForm action={actions.classifyEntry} reference={randomUUID()} submitLabel="Guardar categoría">
      <input type="hidden" name="entryId" value={entry.id} />
      <Select label="Categoría" name="categoryId" defaultValue={splits[0]?.categoryId ?? ''}>
        <option value="">Sin categoría</option>
        {active.map((category) => (
          <option key={category.id} value={category.id}>
            {categoryLabel(category, categories)}
          </option>
        ))}
      </Select>
      <details className="field-wide" open={splits.length > 1 || undefined}>
        <summary className="disclosure-trigger">Dividir entre categorías</summary>
        <div className="mt-3 space-y-4">
          <p className="text-ink-soft text-sm">
            Los montos deben sumar <Amount value={amount} />.
          </p>
          <AmountField
            label="Monto de la primera categoría"
            name="splitAmount"
            defaultValue={splits.length > 1 && splits[0] ? editable(splits[0].amount) : ''}
          />
          {Array.from({ length: rows - 1 }, (_, index) => {
            const i = index + 1
            return (
              <fieldset key={splits[i]?.categoryId ?? `nueva-${i}`} className="split-row">
                <legend className="sr-only">Parte {i + 1}</legend>
                <Select label={`Categoría ${i + 1}`} name="categoryId" defaultValue={splits[i]?.categoryId ?? ''}>
                  <option value="">Ninguna</option>
                  {active.map((category) => (
                    <option key={category.id} value={category.id}>
                      {categoryLabel(category, categories)}
                    </option>
                  ))}
                </Select>
                <AmountField
                  label={`Monto ${i + 1}`}
                  name="splitAmount"
                  defaultValue={splits[i] ? editable(splits[i].amount) : ''}
                />
              </fieldset>
            )
          })}
        </div>
      </details>
    </ActionForm>
  )
}

const editable = ({ minor, scale }: { minor: string; scale: number }) => {
  const digits = minor.padStart(scale + 1, '0')
  return scale ? `${digits.slice(0, -scale)},${digits.slice(-scale)}` : digits
}

type Refunding = { entry: JournalEntry; accounts: AccountSummary[]; amount: Money }

function Refund({ entry, accounts, amount }: Refunding) {
  return (
    <ActionForm action={actions.createOperation} reference={randomUUID()} submitLabel="Registrar devolución">
      <input type="hidden" name="type" value="refund" />
      <input type="hidden" name="relatedEntryId" value={entry.id} />
      <input type="hidden" name="portionUnit" value={amount.unit} />
      <p className="field-wide text-ink-soft text-sm">
        Queda por devolver <Amount value={amount} />.
      </p>
      <Select label="Cuenta que la recibe" name="accountId" required>
        <AccountOptions accounts={accounts} />
      </Select>
      <AmountField label="Importe recibido" name="amount" required />
      <Field
        label="Fecha"
        name="occurredOn"
        type="date"
        defaultValue={civilDate(new Date())}
        max={civilDate(new Date())}
        required
      />
      <Field
        label="Descripción"
        name="description"
        maxLength={120}
        defaultValue={`Devolución: ${entry.description}`.slice(0, 120)}
        required
      />
      <AmountField
        label={`Parte de la compra devuelta (${amount.unit === 'CLF' ? 'UF' : amount.unit})`}
        name="portionAmount"
        hint="Sin este dato queda en la cola de revisión."
      />
      <Field
        label="Respaldo de esa parte"
        name="portionReference"
        maxLength={120}
        hint="Por ejemplo, la nota de crédito."
      />
      {accounts.some((a) => a.unit !== 'CLP') ? (
        <AmountField label="Tasa en pesos" name="rate" hint="Opcional. Solo si tienes la tasa real." />
      ) : null}
    </ActionForm>
  )
}

/** De dónde salió: a mano, o los documentos y avisos que lo respaldan. */
function Origin({ evidence }: { evidence: EntryDetail['evidence'] }) {
  return (
    <div>
      {evidence.length === 0 ? (
        <p className="text-ink-soft text-sm">Registrado a mano, sin documento que lo respalde.</p>
      ) : (
        <ul className="divide-y divide-rule">
          {evidence.map((item) => (
            <li key={item.recordId} className="py-2 text-sm">
              <Link
                href={`/automatizacion/revisar/${item.recordId}`}
                className="break-words font-medium underline underline-offset-4"
              >
                {item.documentName}
              </Link>
              <p className="text-ink-soft">
                {INSTITUTION_PROFILES.find(({ id }) => id === item.institutionId)?.name ?? item.institutionId},{' '}
                {formatFullDay(item.receivedAt.slice(0, 10))}.{' '}
                {item.state === 'confirmed' ? 'Se importó desde aquí.' : 'Se vinculó como respaldo.'}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default async function EntryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ volver?: string }>
}) {
  const back = movementReturn((await searchParams).volver)
  const session = getSession()
  const id = EntryIdSchema.safeParse((await params).id)
  if (!session || !id.success) notFound()
  const [detail, accounts, categories] = await Promise.all([
    session.reader.entryDetail(id.data),
    session.reader.accounts(),
    session.categories.list(),
  ])
  if (!detail.ok && detail.error.code === 'not_found') notFound()
  if (!detail.ok || !accounts.ok || !categories.ok) {
    return (
      <>
        <PageHeader title="Movimiento" />
        <LoadError />
      </>
    )
  }
  const { entry } = detail.value
  const names = new Map<string, string>(accounts.value.map((a) => [a.id, a.name]))
  const { classifiable, refundable, reversible } = entryOptions(detail.value)
  const onCard = entry.postings.some(
    ({ account }) =>
      account.kind === 'account' && accounts.value.some((a) => a.id === account.id && a.productKind === 'credit_card'),
  )
  return (
    <>
      <PageHeader title={entry.description} lead={`${KIND_LABEL[entry.kind]} del ${formatFullDay(entry.occurredOn)}`}>
        <Link href={back.href} className={buttonStyles()}>
          {back.label}
        </Link>
      </PageHeader>
      {classifiable && entry.reversedBy === null ? (
        <p className="mb-4 text-ink-soft text-sm">
          {detail.value.splits.length
            ? detail.value.splits.map((split, i) => {
                const category = categories.value.find(({ id }) => id === split.categoryId)
                return (
                  <span key={split.categoryId}>
                    {i ? ', ' : ''}
                    {category ? categoryLabel(category, categories.value) : 'Categoría no disponible'}{' '}
                    <Amount value={split.amount} />
                  </span>
                )
              })
            : 'Sin categoría'}
        </p>
      ) : null}
      <div className="stack">
        <SectionPanel title="Detalle" icon={Activity}>
          <dl className="facts">
            {entry.postings.map((posting, i) =>
              posting.account.kind === 'account' ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: las partidas de un asiento no cambian de orden.
                <div key={i}>
                  <dt>{names.get(posting.account.id) ?? 'Cuenta'}</dt>
                  <dd className="text-lg">
                    <Amount value={posting.amount} sign />
                  </dd>
                </div>
              ) : null,
            )}
            <div>
              <dt>Fecha contable</dt>
              <dd>{formatFullDay(entry.postedOn)}</dd>
            </div>
          </dl>
          {entry.reversedBy ? (
            <p className="mt-4">
              <Link href={`/movimientos/${entry.reversedBy}`} className="text-brand underline underline-offset-4">
                Revertido: ver la reversión
              </Link>
            </p>
          ) : null}
          {entry.reverses ? (
            <p className="mt-4">
              <Link href={`/movimientos/${entry.reverses}`} className="text-brand underline underline-offset-4">
                Ver el movimiento original
              </Link>
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2 border-rule border-t pt-4 empty:hidden">
            {entry.reversedBy === null && entry.reverses === null ? (
              <DetailDialog title="Origen" trigger="Ver origen" className="disclosure-trigger">
                <Origin evidence={detail.value.evidence} />
              </DetailDialog>
            ) : null}
            {classifiable && entry.reversedBy === null ? (
              <DetailDialog title="Categoría" trigger="Editar categoría" className="disclosure-trigger">
                <Link
                  href={`/configuracion/categorias?${new URLSearchParams({ desde: entry.id, volver: back.href })}`}
                  className={buttonStyles({ variant: 'quiet' })}
                >
                  Administrar categorías
                </Link>
                <Classification detail={detail.value} categories={categories.value} amount={classifiable} />
              </DetailDialog>
            ) : null}
            {entry.kind === 'expense' && entry.reversedBy === null && onCard ? (
              <DetailDialog title="Cuotas" trigger="Editar cuotas" className="disclosure-trigger">
                <p className="mb-4 max-w-prose text-ink-soft text-sm">
                  Solo cuotas sin interés. No crea gastos nuevos. Reemplaza el plan anterior; 1 cuota lo quita.
                </p>
                <ActionForm action={actions.setInstallmentPlan} reference={randomUUID()} submitLabel="Guardar cuotas">
                  <input type="hidden" name="entryId" value={entry.id} />
                  <Field label="Número de cuotas" name="installments" inputMode="numeric" required />
                  <Field label="Primer cierre" name="firstClosingOn" type="date" min={entry.postedOn} required />
                </ActionForm>
              </DetailDialog>
            ) : null}
            {refundable ? (
              <DetailDialog title="Devolución" trigger="Registrar devolución" className="disclosure-trigger">
                <Refund
                  entry={entry}
                  accounts={accounts.value.filter((account) => account.status === 'open')}
                  amount={refundable}
                />
              </DetailDialog>
            ) : null}
            {reversible ? (
              <DetailDialog title="Revertir movimiento" trigger="Revertir" className="disclosure-trigger">
                <p className="mb-4 max-w-prose text-ink-soft text-sm">
                  Se crea un movimiento contrario. El original no se borra.
                </p>
                <ActionForm
                  action={actions.reverseEntry}
                  reference={randomUUID()}
                  submitLabel="Revertir movimiento"
                  variant="secondary"
                >
                  <input type="hidden" name="entryId" value={entry.id} />
                  <Field label="Motivo" name="reason" maxLength={120} required />
                  <Field
                    label="Fecha de la reversión"
                    name="reversedOn"
                    type="date"
                    defaultValue={civilDate(new Date())}
                    max={civilDate(new Date())}
                    required
                  />
                  <label className="check-row field-wide">
                    <input type="checkbox" name="confirm" required />
                    Confirmo que quiero revertirlo
                  </label>
                </ActionForm>
              </DetailDialog>
            ) : null}
          </div>
        </SectionPanel>
      </div>
    </>
  )
}
