import { randomUUID } from 'node:crypto'
import { CalendarDays } from 'lucide-react'
import { ActionChoices } from '@/components/forms/action-choices'
import { ActionForm } from '@/components/forms/action-form'
import { AmountField, Field, Select } from '@/components/forms/fields'
import { BarRow, barsOf } from '@/components/planning/bars'
import { Detail } from '@/components/ui/detail'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { formatDay, formatFullDay } from '@/components/ui/format'
import { Amount, Measured } from '@/components/ui/money'
import { Section } from '@/components/ui/page-header'
import { SectionPanel } from '@/components/ui/section-panel'
import {
  type AccountSummary,
  type LoanInstallment,
  type LoanSchedule,
  type LoanSummary,
  type Money,
  type Movement,
  money,
} from '@/contracts'
import * as actions from '../../../_forms/actions'

export type LoanProps = {
  account: AccountSummary
  schedule: LoanSchedule | null
  summary: LoanSummary | null
  /** Cuentas desde las que se puede pagar. */
  sources: readonly AccountSummary[]
  /** Pagos de deuda ya registrados en este crédito. */
  payments: readonly Movement[]
  today: string
}

/** Las cuotas lejanas quedan plegadas. */
const VISIBLE = 6

const PARTS = [
  ['principal', 'Capital'],
  ['interest', 'Interés'],
  ['fees', 'Comisiones'],
  ['insurance', 'Seguro'],
] as const

function written(value: Money) {
  const digits = value.minor.padStart(value.scale + 1, '0')
  return value.scale === 0 ? digits : `${digits.slice(0, -value.scale)},${digits.slice(-value.scale)}`
}

const lineOf = ({ number, dueOn, total, breakdown }: LoanInstallment) =>
  [number, dueOn, written(total), ...(breakdown ? PARTS.map(([key]) => written(breakdown[key])) : [])].join(';')

/**
 * Deuda al terminar cada año: el saldo de hoy menos el capital de las cuotas pendientes hasta entonces. Sin saldo o sin
 * el desglose de alguna cuota no se calcula.
 */
export function debtByYear(account: AccountSummary, pending: readonly LoanInstallment[]) {
  const { balance } = account
  if (balance.state === 'unknown') return null
  let left = BigInt(balance.value.minor)
  const years = new Map<string, Money>()
  for (const { dueOn, breakdown } of pending) {
    if (!breakdown || breakdown.principal.unit !== balance.value.unit) return null
    left -= BigInt(breakdown.principal.minor)
    years.set(dueOn.slice(0, 4), money(balance.value.unit, left > 0n ? left : 0n))
  }
  return [...years]
}

function Evolution({ years }: { years: [string, Money][] }) {
  const widths = barsOf(years.map(([, value]) => ({ state: 'known', value })))
  return (
    <Section title="Cómo baja la deuda">
      <dl className="space-y-3 text-sm">
        {years.map(([year, value], index) => (
          <BarRow key={year} term={`Fin de ${year}`} width={widths[index] ?? null} color="bg-clay">
            <Amount value={value} />
          </BarRow>
        ))}
      </dl>
    </Section>
  )
}

/** Primero las cuentas en la moneda del crédito: así el pago propone una y su importe. */
const byUnit = (sources: LoanProps['sources'], unit: string) =>
  [...sources].sort((a, b) => Number(b.unit === unit) - Number(a.unit === unit))

function Pay({
  item,
  account,
  sources,
  payments,
  today,
}: { item: LoanInstallment } & Omit<LoanProps, 'schedule' | 'summary'>) {
  const hidden = (
    <>
      <input type="hidden" name="accountId" value={account.id} />
      <input type="hidden" name="number" value={item.number} />
    </>
  )
  const ordered = byUnit(sources, item.total.unit)
  const choices = [
    ...(item.breakdown && sources.length
      ? [
          {
            label: 'Registrar pago',
            content: (
              <ActionForm action={actions.payLoanInstallment} submitLabel="Registrar pago" reference={randomUUID()}>
                {hidden}
                <Select label="Desde" name="fromAccountId" required>
                  {ordered.map((source) => (
                    <option key={source.id} value={source.id}>
                      {source.name} ({source.unit})
                    </option>
                  ))}
                </Select>
                <AmountField
                  label="Lo que salió"
                  name="paid"
                  required
                  defaultValue={ordered[0]?.unit === item.total.unit ? written(item.total) : ''}
                />
                <AmountField label="Comisión de la transferencia (opcional)" name="fee" />
                <Field label="Fecha" name="occurredOn" type="date" required defaultValue={today} max={today} />
              </ActionForm>
            ),
          },
        ]
      : []),
    ...(payments.length
      ? [
          {
            label: 'Vincular un pago',
            content: (
              <ActionForm
                action={actions.settleLoanInstallment}
                submitLabel="Vincular pago ya registrado"
                variant="secondary"
                reference={randomUUID()}
              >
                {hidden}
                <Select label="Pago registrado" name="entryId" required>
                  {payments.map((payment) => (
                    <option key={payment.id} value={payment.entryId ?? ''}>
                      {formatDay(payment.occurredOn)}, {payment.description}
                    </option>
                  ))}
                </Select>
              </ActionForm>
            ),
          },
        ]
      : []),
  ]
  return (
    <DetailDialog title={`Cuota ${item.number}`} trigger="Pagar o vincular" className="detail-summary">
      {choices.length ? (
        <>
          {payments.length ? (
            <p className="mb-3 text-sm">
              {payments.length} {payments.length === 1 ? 'pago reciente para evaluar' : 'pagos recientes para evaluar'}{' '}
              antes de registrar otro.
            </p>
          ) : null}
          <ActionChoices choices={choices} />
        </>
      ) : (
        <p>Falta el desglose de la cuota, una cuenta de origen o un pago ya registrado para vincular.</p>
      )}
    </DetailDialog>
  )
}

function Installment(props: { item: LoanInstallment } & Omit<LoanProps, 'schedule' | 'summary'>) {
  const { item, today } = props
  return (
    <li className="py-4">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <p className="font-medium">Cuota {item.number}</p>
          <p className={item.dueOn < today ? 'text-negative text-sm' : 'text-ink-soft text-sm'}>
            {formatFullDay(item.dueOn)}
            {item.dueOn < today ? '. Pendiente de confirmar' : ''}
          </p>
        </div>
        <Amount value={item.total} className="shrink-0 font-medium" />
      </div>
      <Detail label="Desglose">
        {item.breakdown ? (
          <dl>
            {PARTS.map(([key, label]) => (
              <div key={key} className="flex justify-between gap-4">
                <dt>{label}</dt>
                <dd>{item.breakdown ? <Amount value={item.breakdown[key]} /> : null}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p>El calendario solo trae el total: el capital y el interés no se deducen.</p>
        )}
      </Detail>
      <Pay {...props} />
    </li>
  )
}

function ScheduleForm({ account, schedule, today }: Pick<LoanProps, 'account' | 'schedule' | 'today'>) {
  return (
    <ActionForm action={actions.setLoanSchedule} submitLabel="Guardar calendario" reference={randomUUID()}>
      <input type="hidden" name="accountId" value={account.id} />
      <Field label="Fecha del documento" name="asOf" type="date" required defaultValue={schedule?.asOf} max={today} />
      <div className="field field-wide">
        <label htmlFor="installments">Cuotas, una por línea ({account.unit})</label>
        <textarea
          id="installments"
          name="installments"
          rows={6}
          required
          aria-describedby="installments-hint"
          className="w-full rounded-lg border border-rule-strong bg-surface p-3 font-mono text-sm"
          defaultValue={schedule?.installments.map(lineOf).join('\n')}
        />
        <p id="installments-hint" className="field-hint">
          número;fecha;total y, si los tienes, capital;interés;comisión;seguro. Ejemplo: 1;2027-01-05;12,5;10;2;0,3;0,2
        </p>
      </div>
    </ActionForm>
  )
}

export function Loan(props: LoanProps) {
  const { account, schedule, summary, today } = props
  const paid = new Set(schedule?.settled.map(({ number }) => number))
  const pending = schedule?.installments.filter(({ number }) => !paid.has(number)) ?? []
  const years = debtByYear(account, pending)
  const list = (items: readonly LoanInstallment[]) => (
    <ol className="divide-y divide-rule">
      {items.map((item) => (
        <Installment key={item.number} item={item} {...props} />
      ))}
    </ol>
  )
  return (
    <>
      <Section title="Debes hoy">
        <Measured value={account.balance} className="font-semibold text-3xl tracking-tight" />
        {summary ? (
          <Detail label="Ver detalle">
            <dl>
              <div className="flex justify-between gap-4">
                <dt>Cuotas pagadas y pendientes</dt>
                <dd>
                  {summary.settled} y {summary.pending}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt>Por pagar según calendario</dt>
                <dd>
                  <Measured value={summary.remaining} />
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt>De eso, interés y cargos</dt>
                <dd>
                  <Measured value={summary.cost} />
                </dd>
              </div>
            </dl>
            <p className="mt-2">
              Calendario al {formatFullDay(summary.asOf)}.
              {account.unit === 'CLF' ? ' Lo que pagues en pesos depende de la UF de cada día de pago.' : ''}
            </p>
          </Detail>
        ) : null}
      </Section>
      {years && years.length > 0 ? <Evolution years={years} /> : null}
      <SectionPanel
        title="Cuotas pendientes"
        icon={CalendarDays}
        action={
          <DetailDialog
            className="disclosure-trigger"
            title={schedule ? 'Reemplazar el calendario' : 'Cargar el calendario'}
            trigger={schedule ? 'Reemplazar el calendario' : 'Cargar el calendario'}
          >
            <ScheduleForm account={account} schedule={schedule} today={today} />
          </DetailDialog>
        }
      >
        {schedule === null ? (
          <p className="text-ink-soft text-sm">
            Sin calendario. Cópialo desde el documento de tu acreedor: no se calcula ninguna cuota.
          </p>
        ) : (
          list(pending.slice(0, VISIBLE))
        )}
        <div className="mt-4 flex flex-wrap gap-2 empty:hidden">
          {pending.length > VISIBLE ? (
            <DetailDialog
              className="disclosure-trigger"
              title={<>Ver las otras {pending.length - VISIBLE}</>}
              trigger={<>Ver las otras {pending.length - VISIBLE}</>}
            >
              {list(pending.slice(VISIBLE))}
            </DetailDialog>
          ) : null}
          {schedule && schedule.settled.length > 0 ? (
            <DetailDialog
              className="disclosure-trigger"
              title={<>Pagadas ({schedule.settled.length})</>}
              trigger={<>Pagadas ({schedule.settled.length})</>}
            >
              <ul className="divide-y divide-rule">
                {schedule.settled.map(({ number }) => (
                  <li key={number} className="flex flex-wrap items-center justify-between gap-4 py-3">
                    <span>Cuota {number}</span>
                    <ActionForm
                      action={actions.settleLoanInstallment}
                      submitLabel="Dejar pendiente"
                      variant="secondary"
                      reference={randomUUID()}
                    >
                      <input type="hidden" name="accountId" value={account.id} />
                      <input type="hidden" name="number" value={number} />
                      <input type="hidden" name="undo" value="true" />
                    </ActionForm>
                  </li>
                ))}
              </ul>
            </DetailDialog>
          ) : null}
        </div>
      </SectionPanel>
    </>
  )
}
