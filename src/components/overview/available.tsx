import type { ReactNode } from 'react'
import type { Availability, MeasuredMoney, Overview } from '@/contracts'
import { cn } from '../ui/cn'
import { formatDay, formatFullDay } from '../ui/format'
import { isKnownZero, Measured } from '../ui/money'
import { QuoteNote } from '../ui/quote-note'
import { Figure } from './figure'

const PARTS = [
  { key: 'free', label: 'Libre para gastar', swatch: 'bg-brand' },
  { key: 'reserved', label: 'Reservado', swatch: 'bg-sage' },
  { key: 'committed', label: 'Comprometido', swatch: 'bg-clay' },
] as const

const minor = (measured: MeasuredMoney) => (measured.state === 'unknown' ? null : BigInt(measured.value.minor))

/** Proporción en milésimas. Es una medida de ancho, nunca un importe. */
export function shares(overview: Pick<Overview, 'liquid' | 'free' | 'reserved' | 'committed'>): number[] | null {
  const values = [overview.liquid, ...PARTS.map((part) => overview[part.key])]
  if (values.some((value) => value.state === 'unknown')) return null
  const known = values.filter((value) => value.state !== 'unknown')
  if (known.some((value) => value.value.unit !== known[0]?.value.unit || value.value.scale !== known[0]?.value.scale))
    return null
  const total = minor(overview.liquid)
  const parts = PARTS.map((part) => minor(overview[part.key]))
  if (total === null || total <= 0n || parts.some((value) => value === null || value < 0n)) return null
  if (parts.reduce<bigint>((sum, value) => sum + (value ?? 0n), 0n) !== total) return null
  return parts.map((value) => Number(((value as bigint) * 1000n) / total))
}

/** La planificación calculada y los nombres con que se muestra. Sin ella, el resumen dice lo que aún no sabe. */
export type Planned = {
  availability: Availability
  accountNames: ReadonlyMap<string, string>
  goalNames: ReadonlyMap<string, string>
}

type Line = { key: string; label: string; note?: string; value: MeasuredMoney }

/** Lo que compone una cifra, línea por línea. */
function Lines({ lines }: { lines: readonly Line[] }) {
  if (lines.length === 0) return null
  return (
    <ul className="mt-2 divide-y divide-rule">
      {lines.map((line) => (
        <li key={line.key} className="flex items-baseline justify-between gap-4 py-2">
          <span className="min-w-0 break-words">
            {line.label}
            {line.note ? <span className="block text-ink-soft">{line.note}</span> : null}
          </span>
          <Measured value={line.value} className="shrink-0 text-right" />
        </li>
      ))}
    </ul>
  )
}

/** Las cifras de la planificación, con las cuentas, reservas, pagos e ingresos que las componen. */
function linesOf({ availability, accountNames, goalNames }: Planned) {
  const account = (id: string) => accountNames.get(id) ?? 'Cuenta'
  return {
    liquid: availability.liquidAccounts.map(({ accountId, amount }) => ({
      key: accountId,
      label: account(accountId),
      value: amount,
    })),
    reserved: availability.liquidReserves.map(({ goalId, accountId, amount }) => ({
      key: `${goalId}-${accountId}`,
      label: goalNames.get(goalId) ?? 'Meta',
      note: account(accountId),
      value: amount,
    })),
    committed: availability.payments.map((payment) => ({
      key: `${payment.kind}-${payment.accountId}-${payment.dueOn}-${payment.description}`,
      label: payment.description ?? account(payment.accountId),
      note: formatDay(payment.dueOn),
      value: payment.amount,
    })),
    incomes: availability.incomes.map((income) => ({
      key: `${income.accountId}-${income.date}-${income.description}`,
      label: income.description,
      note: formatDay(income.date),
      value: income.amount,
    })),
  }
}

export function Available({
  overview,
  detailed = true,
  summaryAction,
  planned,
  summaryAvailability,
  horizonControl,
  reviewAction,
}: {
  overview: Overview
  detailed?: boolean
  summaryAction?: ReactNode
  planned?: Planned
  summaryAvailability?: Availability
  horizonControl?: ReactNode
  reviewAction?: ReactNode
}) {
  const projection = planned?.availability ?? summaryAvailability
  const figures = projection ?? overview
  const widths = detailed ? shares(figures) : null
  const overdrawn = figures.free.state !== 'unknown' && figures.free.value.minor.startsWith('-')
  const unconfirmed = projection?.unconfirmed.length ?? 0
  const possiblyPaid = projection?.possiblyPaid.length ?? 0
  const lines = planned && detailed ? linesOf(planned) : null
  return (
    <section aria-labelledby="disponible" className={cn('availability', !detailed && 'availability-summary')}>
      <div className="available-total">
        <h2 id="disponible" className="font-medium text-ink-soft">
          Puedes gastar
        </h2>
        <Measured value={figures.free} className="available-amount" />
        {projection ? <p className="mt-2 text-ink-soft text-sm">Hasta el {formatFullDay(projection.until)}.</p> : null}
        {overdrawn ? <p className="mt-3 text-negative">Lo comprometido y reservado supera tu dinero líquido.</p> : null}
        <div className="available-alerts">
          {reviewAction}
          {unconfirmed > 0 ? (
            <a href="/planificacion">
              {unconfirmed === 1 ? '1 fecha por confirmar' : `${unconfirmed} fechas por confirmar`}
            </a>
          ) : null}
          {possiblyPaid > 0 ? (
            <a href="/planificacion">
              {possiblyPaid === 1 ? '1 pago por vincular' : `${possiblyPaid} pagos por vincular`}
            </a>
          ) : null}
        </div>
        {summaryAction ? <div className="mt-3">{summaryAction}</div> : null}
      </div>
      {detailed ? (
        <div className="available-breakdown">
          <Figure label="Tu dinero líquido" value={figures.liquid}>
            <p>Cuentas corrientes y vista, efectivo y ahorro. No incluye cupos, inversiones ni bienes.</p>
            {lines ? <Lines lines={lines.liquid} /> : null}
          </Figure>
          {widths ? (
            <div aria-hidden="true" className="my-3 flex h-2.5 gap-1 overflow-hidden rounded-sm">
              {PARTS.map((part, index) => (
                <div key={part.key} className={part.swatch} style={{ width: `${(widths[index] ?? 0) / 10}%` }} />
              ))}
            </div>
          ) : null}
          <Figure label="Libre para gastar" value={figures.free} swatch="bg-brand">
            {horizonControl}
            <p>Tu dinero líquido, menos lo reservado, menos lo comprometido que ninguna reserva cubre.</p>
          </Figure>
          <Figure label="Reservado" value={figures.reserved} swatch="bg-sage">
            <p>Lo que apartaste para tus metas. Sigue en tus cuentas.</p>
            {lines ? <Lines lines={lines.reserved} /> : null}
            {planned && planned.availability.overReserved.length > 0 ? (
              <p className="mt-2 text-negative">
                Reservas más que el saldo en{' '}
                {planned.availability.overReserved.map((id) => planned.accountNames.get(id) ?? 'una cuenta').join(', ')}
                .
              </p>
            ) : null}
          </Figure>
          <Figure label="Comprometido" value={figures.committed} swatch="bg-clay">
            <p>Lo que debes de tus tarjetas y lo que vence en créditos y gastos recurrentes.</p>
            {planned ? (
              <>
                <Lines lines={lines?.committed ?? []} />
                {planned.availability.undated.length > 0 ? (
                  <p className="mt-2">
                    Sin fecha de vencimiento, no incluido:{' '}
                    {planned.availability.undated
                      .map(({ accountId }) => planned.accountNames.get(accountId) ?? 'una tarjeta')
                      .join(', ')}
                    .
                  </p>
                ) : null}
                {isKnownZero(planned.availability.covered) ? null : (
                  <div className="mt-2 flex items-baseline justify-between gap-4">
                    <span>Ya cubierto por reservas</span>
                    <Measured value={planned.availability.covered} />
                  </div>
                )}
                {planned.availability.unscheduled.length > 0 ? (
                  <p className="mt-2">
                    Sin calendario de cuotas, no incluido:{' '}
                    {planned.availability.unscheduled
                      .map((id) => planned.accountNames.get(id) ?? 'un crédito')
                      .join(', ')}
                    .
                  </p>
                ) : null}
              </>
            ) : null}
          </Figure>
          {planned ? (
            <Figure label="Ingresos esperados" value={planned.availability.expectedIncome}>
              <p>Se muestran aparte: no aumentan lo que puedes gastar hasta que lleguen.</p>
              <Lines lines={lines?.incomes ?? []} />
            </Figure>
          ) : null}
          {overview.quotes.map((applied) => (
            <QuoteNote key={applied.quote.base} applied={applied} />
          ))}
        </div>
      ) : null}
    </section>
  )
}
