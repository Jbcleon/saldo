import type { CardSummary } from '@/contracts'
import { Bar } from '../planning/bars'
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
export function CardFigures({
  card,
  showStatementStatus = false,
}: {
  card: CardSummary
  showStatementStatus?: boolean
}) {
  const limit = card.terms?.creditLimit
  const used = card.debt.state === 'unknown' ? null : BigInt(card.debt.value.minor)
  const total =
    limit &&
    card.debt.state !== 'unknown' &&
    limit.unit === card.debt.value.unit &&
    limit.scale === card.debt.value.scale
      ? BigInt(limit.minor)
      : null
  const ratio = used !== null && used >= 0n && total !== null && total > 0n ? Number((used * 1000n) / total) / 10 : null
  return (
    <div className="card-summary">
      <div className="credit-bill">
        <dl>
          <dt>Facturado por pagar</dt>
          <dd>
            <Measured value={card.billed} className="credit-billed-amount" />
          </dd>
        </dl>
        <p>
          {card.statement
            ? `${showStatementStatus ? `${STATEMENT_LABEL[card.statement.state]}. ` : ''}Vence el ${date(card.statement.dueOn)}`
            : `Próximo vencimiento: ${date(card.nextDueOn)}`}
        </p>
      </div>
      <div className="credit-capacity">
        <dl className="card-figures">
          <div>
            <dt>Deuda</dt>
            <dd>
              <Measured value={card.debt} className="font-medium text-lg" />
            </dd>
          </div>
          <div>
            <dt>Cupo disponible</dt>
            <dd>
              <Measured value={card.available} className="font-medium text-lg" />
            </dd>
          </div>
        </dl>
        <Bar width={ratio === null ? null : Math.min(100, ratio)} />
        {used !== null && total !== null && used > total ? (
          <p className="mt-2 text-negative text-sm">La deuda registrada supera el cupo.</p>
        ) : null}
        <p className="mt-2 text-ink-soft text-sm">
          {limit ? (
            <>
              Cupo total <Amount value={limit} />. No es dinero propio.
            </>
          ) : (
            'Cupo total sin dato. No es dinero propio.'
          )}
        </p>
      </div>
      <dl className="card-figures credit-next">
        <div>
          <dt>Próximo estado de cuenta</dt>
          <dd>
            <Measured value={card.next} className="font-medium" />
          </dd>
        </div>
        <div>
          <dt>Cuotas posteriores</dt>
          <dd>
            <Measured value={card.future} className="font-medium" />
          </dd>
        </div>
        <div>
          <dt>Próximo cierre</dt>
          <dd>{date(card.nextClosingOn)}</dd>
        </div>
        <div>
          <dt>Próximo vencimiento</dt>
          <dd>{date(card.nextDueOn)}</dd>
        </div>
      </dl>
    </div>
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
