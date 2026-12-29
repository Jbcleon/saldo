import { FileText } from 'lucide-react'
import Link from 'next/link'
import type { Movement, StatementMovement } from '@/contracts'
import { cn } from '../ui/cn'
import { formatFullDay } from '../ui/format'
import { Amount } from '../ui/money'
import { QuoteNote } from '../ui/quote-note'
import { MovementIcon } from './movement-icon'
import { OriginMark, StatusMark } from './status'

type ActivityItem = Movement | StatementMovement

const statementLabels = {
  expense: 'Sin categoría',
  income: 'Ingreso',
  interest: 'Ingreso por intereses',
  shared_reimbursement: 'Reembolso compartido',
  own_transfer: 'Traspaso propio',
  unclassified: 'Por clasificar',
} satisfies Record<StatementMovement['treatment'], string>

/** Agrupa por día conservando el orden en que llegan los movimientos. */
export function byDay<T extends ActivityItem>(items: T[]): [string, T[]][] {
  const days = new Map<string, T[]>()
  for (const item of items) {
    const day = days.get(item.occurredOn)
    if (day) day.push(item)
    else days.set(item.occurredOn, [item])
  }
  return [...days]
}

function detail(movement: Movement) {
  const counter = movement.counterAccountName
  return [movement.category, movement.accountName, counter ? `con ${counter}` : null].filter(Boolean).join(', ')
}

export function MovementList({
  items,
  headingLevel = 2,
  compact = false,
  linked = false,
  returnTo,
}: {
  items: ActivityItem[]
  headingLevel?: 2 | 3
  compact?: boolean
  /** Enlaza cada asiento confirmado con su detalle. */
  linked?: boolean
  returnTo?: string
}) {
  const query = returnTo ? `?${new URLSearchParams({ volver: returnTo })}` : ''
  const Heading = `h${headingLevel}` as const
  return (
    <div className={cn('movement-list', compact && 'movement-list-compact')}>
      {byDay(items).map(([date, movements]) => (
        <div key={date}>
          <Heading className="movement-date">{formatFullDay(date)}</Heading>
          <ul className="divide-y divide-rule">
            {movements.map((movement) => {
              if ('treatment' in movement) {
                return (
                  <li key={movement.id} className="movement-row">
                    <span aria-hidden="true" className="movement-symbol">
                      <FileText className="size-4" />
                    </span>
                    <div className="movement-text">
                      <p className="break-words font-medium">
                        {linked && movement.treatment === 'expense' ? (
                          <Link href={`/movimientos/cartola/${movement.id}${query}`} className="entry-link">
                            {movement.description}
                          </Link>
                        ) : (
                          movement.description
                        )}
                      </p>
                      <p className="movement-detail break-words text-ink-soft text-sm">{movement.accountName}</p>
                      <p className="mt-1 text-ink-soft text-xs">
                        Cartola histórica, {movement.category ?? statementLabels[movement.treatment]}
                      </p>
                    </div>
                    {compact ? (
                      <p className="movement-account text-ink-soft text-sm">
                        {movement.accountName}
                        {movement.counterAccountName ? (
                          <span className="block text-xs">con {movement.counterAccountName}</span>
                        ) : null}
                      </p>
                    ) : null}
                    <Amount
                      value={movement.amount}
                      sign
                      className={cn(
                        'movement-amount font-semibold',
                        BigInt(movement.amount.minor) > 0n && 'text-brand',
                      )}
                    />
                  </li>
                )
              }
              return (
                <li key={movement.id} className="movement-row">
                  <span aria-hidden="true" className="movement-symbol">
                    <MovementIcon movement={movement} />
                  </span>
                  <div className="movement-text">
                    <p className={cn('break-words font-medium', movement.status === 'reversed' && 'line-through')}>
                      {linked && movement.entryId ? (
                        <Link href={`/movimientos/${movement.entryId}${query}`} className="entry-link">
                          {movement.description}
                        </Link>
                      ) : (
                        movement.description
                      )}
                    </p>
                    <p className="movement-detail break-words text-ink-soft text-sm">{detail(movement)}</p>
                    {movement.quotes.map((applied) => (
                      <QuoteNote key={`${applied.quote.base}-${applied.quote.quote}`} applied={applied} />
                    ))}
                    {compact ? (
                      <p className="movement-category text-ink-soft text-sm">{movement.category ?? 'Sin categoría'}</p>
                    ) : null}
                    <p className="mt-1 flex flex-wrap gap-x-3 empty:hidden">
                      <StatusMark status={movement.status} />
                      <OriginMark origin={movement.origin} status={movement.status} />
                    </p>
                  </div>
                  {compact ? (
                    <p className="movement-account text-ink-soft text-sm">
                      {movement.accountName}
                      {movement.counterAccountName ? (
                        <span className="block text-xs">con {movement.counterAccountName}</span>
                      ) : null}
                    </p>
                  ) : null}
                  <Amount
                    value={movement.amount}
                    sign
                    className={cn(
                      'movement-amount font-semibold',
                      BigInt(movement.amount.minor) > 0n ? 'text-brand' : 'text-ink',
                    )}
                  />
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </div>
  )
}
