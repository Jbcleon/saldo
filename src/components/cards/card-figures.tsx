import type { CardSummary } from '@/contracts'
import { formatFullDay } from '../ui/format'
import { Amount, Measured } from '../ui/money'

export const STATEMENT_LABEL = {
  unpaid: 'Pendiente de pago',
  partially_paid: 'Pagado en parte',
  paid: 'Pagado',
  overdue: 'Vencido',
} as const

const date = (value: string | null) => (value ? formatFullDay(value) : 'Sin dato')

/** Cifras de una tarjeta, tal como las calcula el motor. El cupo nunca se suma al dinero propio. */
export function CardFigures({ card }: { card: CardSummary }) {
  const figures = [
    ['Deuda', card.debt],
    ['Cupo disponible', card.available],
    ['Facturado por pagar', card.billed],
    ['Próximo estado de cuenta', card.next],
    ['Cuotas posteriores', card.future],
  ] as const
  return (
    <dl className="card-figures">
      {figures.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            <Measured value={value} className="font-medium text-lg" />
          </dd>
        </div>
      ))}
      <div>
        <dt>Próximo cierre</dt>
        <dd>{date(card.nextClosingOn)}</dd>
      </div>
      <div>
        <dt>Próximo vencimiento</dt>
        <dd>{date(card.nextDueOn)}</dd>
      </div>
    </dl>
  )
}

export function StatementFacts({ statement }: { statement: NonNullable<CardSummary['statement']> }) {
  return (
    <div className="space-y-4">
      <p className={statement.state === 'overdue' ? 'font-medium text-negative' : 'font-medium'}>
        {STATEMENT_LABEL[statement.state]}. Vence el {formatFullDay(statement.dueOn)}.
      </p>
      <dl className="card-figures">
        <div>
          <dt>Total facturado al {formatFullDay(statement.closingOn)}</dt>
          <dd>
            <Amount value={statement.total} />
          </dd>
        </div>
        <div>
          <dt>Pagado</dt>
          <dd>
            <Amount value={statement.paid} />
          </dd>
        </div>
        <div>
          <dt>Pendiente</dt>
          <dd>
            <Amount value={statement.outstanding} />
          </dd>
        </div>
        {statement.minimum ? (
          <div>
            <dt>Pago mínimo informado</dt>
            <dd>
              <Amount value={statement.minimum} />
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Diferencia con lo registrado</dt>
          <dd>
            <Measured value={statement.difference} />
          </dd>
        </div>
      </dl>
    </div>
  )
}
