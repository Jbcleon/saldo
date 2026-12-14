import { randomUUID } from 'node:crypto'
import Link from 'next/link'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field, Select } from '@/components/forms/fields'
import { formatDay } from '@/components/ui/format'
import { Measured } from '@/components/ui/money'
import { Section } from '@/components/ui/page-header'
import {
  type AccountSummary,
  type Category,
  type Money,
  type Recurrence,
  type RecurrenceTerms,
  UNIT_CODES,
} from '@/contracts'
import * as actions from '../_forms/actions'
import type { AgendaItem } from './agenda'

const STATUS = {
  expected: 'Esperado',
  confirmed: 'Confirmado',
  review: 'Pendiente de confirmar',
  skipped: 'Omitido',
} as const

const statusOf = ({ status, income }: AgendaItem) =>
  status === 'paid' ? (income ? 'Recibido' : 'Pagado') : STATUS[status]

const FREQUENCIES = [
  ['month:1', 'Cada mes'],
  ['week:1', 'Cada semana'],
  ['week:2', 'Cada 2 semanas'],
  ['month:2', 'Cada 2 meses'],
  ['month:3', 'Cada 3 meses'],
  ['month:6', 'Cada 6 meses'],
  ['month:12', 'Cada año'],
] as const

function written(money: Money | null) {
  if (!money) return ''
  const digits = money.minor.padStart(money.scale + 1, '0')
  return money.scale === 0 ? digits : `${digits.slice(0, -money.scale)},${digits.slice(-money.scale)}`
}

type Choices = { accounts: readonly AccountSummary[]; categories: readonly Category[] }

export function RecurrenceForm({
  id,
  terms,
  accounts,
  categories,
}: { id?: string; terms?: RecurrenceTerms } & Choices) {
  const value = terms ? (terms.expected.kind === 'fixed' ? terms.expected.amount : terms.expected.estimate) : null
  const frequency = terms ? `${terms.frequency.period}:${terms.frequency.every}` : 'month:1'
  return (
    <ActionForm action={actions.saveRecurrence} submitLabel={id ? 'Guardar cambios' : 'Crear'} reference={randomUUID()}>
      {id ? <input type="hidden" name="recurrenceId" value={id} /> : null}
      {terms?.frequency.period === 'month' ? <input type="hidden" name="day" value={terms.frequency.day} /> : null}
      {terms ? (
        <>
          <input type="hidden" name="kind" value={terms.kind} />
          <input type="hidden" name="unit" value={terms.unit} />
          <input type="hidden" name="toleranceDays" value={terms.toleranceDays} />
        </>
      ) : (
        <Select label="Tipo" name="kind" defaultValue="expense">
          <option value="expense">Gasto, suscripción o pago programado</option>
          <option value="income">Ingreso</option>
        </Select>
      )}
      <Field label="Descripción" name="description" required defaultValue={terms?.description} />
      <Select label="Cuenta" name="accountId" required defaultValue={terms?.accountId}>
        {accounts
          .filter(({ status }) => status === 'open')
          .map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}
            </option>
          ))}
      </Select>
      <AmountField label="Importe" name="amount" defaultValue={written(value)} />
      {terms ? null : (
        <Select label="Moneda" name="unit" defaultValue="CLP">
          {UNIT_CODES.map((unit) => (
            <option key={unit} value={unit}>
              {unit}
            </option>
          ))}
        </Select>
      )}
      <label className="check-row">
        <input type="checkbox" name="variable" defaultChecked={terms?.expected.kind === 'variable'} />
        El importe varía
      </label>
      <Select label="Frecuencia" name="frequency" defaultValue={frequency}>
        {FREQUENCIES.map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </Select>
      <Field label={id ? 'Rige desde' : 'Primera fecha'} name="startsOn" type="date" required />
      <Select label="Categoría (opcional)" name="categoryId" defaultValue={terms?.categoryId ?? ''}>
        <option value="">Sin categoría</option>
        {categories
          .filter(({ archived }) => !archived)
          .map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
      </Select>
    </ActionForm>
  )
}

function Resolve({ item }: { item: AgendaItem & { kind: 'recurrence' } }) {
  const hidden = (state: string) => (
    <>
      <input type="hidden" name="recurrenceId" value={item.recurrenceId} />
      <input type="hidden" name="expectedOn" value={item.expectedOn} />
      <input type="hidden" name="state" value={state} />
    </>
  )
  if (item.status === 'paid' || item.status === 'skipped') {
    return (
      <details className="filter-disclosure">
        <summary>Deshacer</summary>
        <ActionForm
          action={actions.resolveOccurrence}
          submitLabel="Dejar pendiente"
          variant="secondary"
          reference={randomUUID()}
        >
          {hidden('pending')}
        </ActionForm>
      </details>
    )
  }
  return (
    <details className="filter-disclosure">
      <summary>{item.income ? 'Confirmar u omitir' : 'Marcar pagado u omitir'}</summary>
      {item.candidates.length > 0 ? (
        <ActionForm action={actions.resolveOccurrence} submitLabel="Vincular movimiento" reference={randomUUID()}>
          {hidden('settled')}
          <Select label="Movimiento registrado" name="entryId" required>
            {item.candidates.map((movement) => (
              <option key={movement.entryId} value={movement.entryId}>
                {formatDay(movement.occurredOn)} · {movement.description}
              </option>
            ))}
          </Select>
        </ActionForm>
      ) : (
        <p className="field-hint">
          Primero{' '}
          <Link href="/registrar" className="text-brand underline underline-offset-4">
            registra el movimiento
          </Link>{' '}
          y después vincúlalo aquí.
        </p>
      )}
      <ActionForm
        action={actions.resolveOccurrence}
        submitLabel="Confirmar sin pagar"
        variant="secondary"
        reference={randomUUID()}
      >
        {hidden('confirmed')}
        <input type="hidden" name="unit" value={item.amount.state === 'unknown' ? '' : item.amount.value.unit} />
        <Field label="Fecha confirmada" name="date" type="date" required defaultValue={item.on} />
        <AmountField
          label="Importe confirmado"
          name="amount"
          required
          defaultValue={item.amount.state === 'unknown' ? '' : written(item.amount.value)}
        />
      </ActionForm>
      <ActionForm
        action={actions.resolveOccurrence}
        submitLabel="Omitir esta vez"
        variant="secondary"
        reference={randomUUID()}
      >
        {hidden('skipped')}
        <Field label="Motivo (opcional)" name="note" />
      </ActionForm>
    </details>
  )
}

const isResolved = ({ status }: AgendaItem) => status === 'paid' || status === 'skipped'

function Rows({ items }: { items: readonly AgendaItem[] }) {
  return (
    <ol className="divide-y divide-rule">
      {items.map((item) => (
        <li key={item.key} className="py-4">
          <div className="flex items-baseline justify-between gap-4">
            <div className="min-w-0 break-words">
              <p className="font-medium">
                {item.kind === 'recurrence' ? (
                  item.label
                ) : (
                  <Link
                    href={`/tarjetas/${item.kind === 'loan' ? 'credito/' : ''}${item.accountId}`}
                    className="entry-link"
                  >
                    {item.label}
                  </Link>
                )}
              </p>
              <p className={item.status === 'review' ? 'text-negative text-sm' : 'text-ink-soft text-sm'}>
                {formatDay(item.on)} · {statusOf(item)}
              </p>
              {item.possiblyPaid ? (
                <p className="text-negative text-sm">Hay un movimiento por el mismo importe: vincúlalo.</p>
              ) : null}
            </div>
            <div className="shrink-0 text-right">
              <Measured value={item.amount} className="font-medium" />
              {item.income ? <span className="block text-ink-soft text-sm">Ingreso</span> : null}
            </div>
          </div>
          {item.kind === 'recurrence' ? <Resolve item={item} /> : null}
        </li>
      ))}
    </ol>
  )
}

/** Primero lo pendiente; lo pagado y lo omitido queda plegado, a mano para deshacerlo. */
export function Agenda({ items }: { items: readonly AgendaItem[] }) {
  if (items.length === 0) {
    return <p className="text-ink-soft text-sm">Agrega un gasto o ingreso que se repita para ver sus fechas.</p>
  }
  const resolved = items.filter(isResolved)
  return (
    <>
      <Rows items={items.filter((item) => !isResolved(item))} />
      {resolved.length > 0 ? (
        <details className="filter-disclosure">
          <summary>Pagadas y omitidas ({resolved.length})</summary>
          <Rows items={resolved} />
        </details>
      ) : null}
    </>
  )
}

export function Recurrences({ recurrences, accounts, categories }: { recurrences: readonly Recurrence[] } & Choices) {
  return (
    <Section title="Lo que se repite">
      <ul className="divide-y divide-rule">
        {recurrences.map((recurrence) => {
          const terms = recurrence.versions.at(-1)
          if (!terms) return null
          return (
            <li key={recurrence.id} className="py-3">
              <p className="break-words font-medium">{terms.description}</p>
              {recurrence.endsOn ? (
                <p className="text-ink-soft text-sm">Termina el {formatDay(recurrence.endsOn)}</p>
              ) : null}
              <details className="filter-disclosure">
                <summary>Modificar o terminar</summary>
                <RecurrenceForm id={recurrence.id} terms={terms} accounts={accounts} categories={categories} />
                <ActionForm
                  action={actions.endRecurrence}
                  submitLabel={recurrence.endsOn ? 'Quitar término' : 'Terminar'}
                  variant="secondary"
                  reference={randomUUID()}
                >
                  <input type="hidden" name="recurrenceId" value={recurrence.id} />
                  {recurrence.endsOn ? (
                    <input type="hidden" name="resume" value="true" />
                  ) : (
                    <Field label="Último día" name="endsOn" type="date" required />
                  )}
                </ActionForm>
              </details>
            </li>
          )
        })}
      </ul>
      <details className="filter-disclosure">
        <summary>Agregar gasto o ingreso que se repite</summary>
        <RecurrenceForm accounts={accounts} categories={categories} />
      </details>
    </Section>
  )
}
