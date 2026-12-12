import type { Movement } from '@/contracts'
import { cn } from '../ui/cn'
import { formatFullDay } from '../ui/format'
import { Amount } from '../ui/money'
import { StatusMark } from './status'

/** Agrupa por día conservando el orden en que llegan los movimientos. */
export function byDay(items: Movement[]): [string, Movement[]][] {
  const days = new Map<string, Movement[]>()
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

export function MovementList({ items, headingLevel = 2 }: { items: Movement[]; headingLevel?: 2 | 3 }) {
  const Heading = `h${headingLevel}` as const
  return (
    <div className="space-y-6">
      {byDay(items).map(([date, movements]) => (
        <div key={date}>
          <Heading className="border-rule border-b pb-2 text-ink-soft text-sm">{formatFullDay(date)}</Heading>
          <ul className="divide-y divide-rule">
            {movements.map((movement) => (
              <li key={movement.id} className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className={cn('break-words font-medium', movement.status === 'reversed' && 'line-through')}>
                    {movement.description}
                  </p>
                  <p className="break-words text-ink-soft text-sm">{detail(movement)}</p>
                  <p className="mt-1 empty:hidden">
                    <StatusMark status={movement.status} />
                  </p>
                </div>
                <Amount
                  value={movement.amount}
                  sign
                  className={cn(
                    'font-semibold',
                    movement.kind === 'income' || movement.kind === 'refund' ? 'text-brand' : 'text-ink',
                  )}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
