import { CheckCheck, Clock, type LucideIcon, TriangleAlert, Undo2 } from 'lucide-react'
import type { Movement } from '@/contracts'
import { cn } from '../ui/cn'

type Status = Movement['status']

export const STATUS_LABEL: Record<Status, string> = {
  needs_review: 'Por revisar',
  provisional: 'Provisional',
  confirmed: 'Confirmado',
  reconciled: 'Conciliado',
  reversed: 'Revertido',
}

// Confirmado es el estado normal y no se marca: la lista solo llama la atención sobre las excepciones.
const MARKS: Partial<Record<Status, LucideIcon>> = {
  needs_review: TriangleAlert,
  provisional: Clock,
  reconciled: CheckCheck,
  reversed: Undo2,
}

export function StatusMark({ status }: { status: Status }) {
  const Icon = MARKS[status]
  if (!Icon) return null
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs',
        status === 'needs_review' ? 'bg-notice font-medium text-negative' : 'bg-tint text-ink',
      )}
    >
      <Icon aria-hidden="true" className="size-3.5" />
      {STATUS_LABEL[status]}
    </span>
  )
}
