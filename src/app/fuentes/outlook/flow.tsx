import { CheckSquare, ChevronRight, ListFilter, type LucideIcon, Mail } from 'lucide-react'
import Link from 'next/link'
import { cn } from '@/components/ui/cn'

type Stage = {
  title: string
  status: string
  icon: LucideIcon
  warning?: boolean
  href?: string
}

export function OutlookFlow({
  sourceStatus,
  sourceWarning,
  recognized,
  pending,
}: {
  sourceStatus: string
  sourceWarning: boolean
  recognized: number | null
  pending: number | null
}) {
  const stages: Stage[] = [
    { title: 'Revisar Outlook', status: sourceStatus, icon: Mail, warning: sourceWarning },
    {
      title: 'Reconocer avisos',
      status:
        recognized === null ? 'Sin recuento disponible' : `${recognized.toLocaleString('es-CL')} avisos por preparar`,
      icon: ListFilter,
    },
    {
      title: 'Confirmar movimientos',
      status:
        pending === null
          ? 'Cola no disponible'
          : pending
            ? `${pending.toLocaleString('es-CL')} en la cola general`
            : 'Nada pendiente',
      icon: CheckSquare,
      ...(pending === null ? {} : { href: '#por-confirmar' }),
    },
  ]

  return (
    <section aria-labelledby="outlook-flow" className="col-span-full rounded-xl border border-rule bg-paper p-4 sm:p-6">
      <h2 id="outlook-flow" className="mb-4 font-medium text-lg">
        Flujo de Outlook
      </h2>
      <ol className="grid gap-1.5 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] md:items-stretch">
        {stages.map(({ title, status, icon: Icon, warning, href }, index) => {
          const content = (
            <>
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-tint text-brand">
                <Icon aria-hidden="true" className="size-5" />
              </span>
              <span className="min-w-0">
                <span className="block break-words font-medium text-sm">{title}</span>
                <span className={cn('mt-0.5 block break-words text-xs', warning ? 'text-negative' : 'text-ink-soft')}>
                  {status}
                </span>
              </span>
            </>
          )
          const panel = 'flex h-full min-w-0 items-center gap-3 rounded-lg border border-rule bg-surface p-3'
          return (
            <li key={title} className="min-w-0 md:contents">
              {href ? (
                <Link href={href} className={cn(panel, 'hover:bg-tint')}>
                  {content}
                </Link>
              ) : (
                <div className={panel}>{content}</div>
              )}
              {index < stages.length - 1 ? (
                <span aria-hidden="true" className="flex h-6 items-center pl-3 text-ink-soft md:h-auto md:pl-0">
                  <ChevronRight className="size-4 rotate-90 md:rotate-0" />
                </span>
              ) : null}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
