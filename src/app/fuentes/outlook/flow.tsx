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
  recognitionStatus,
  pending,
}: {
  sourceStatus: string
  sourceWarning: boolean
  recognized: number | null
  recognitionStatus?: string
  pending: number | null
}) {
  const stages: Stage[] = [
    { title: 'Revisar Outlook', status: sourceStatus, icon: Mail, warning: sourceWarning },
    {
      title: 'Reconocer avisos',
      status:
        recognitionStatus ??
        (recognized === null ? 'Sin recuento disponible' : `${recognized.toLocaleString('es-CL')} avisos por preparar`),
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
      <ol className="grid md:grid-cols-3 md:gap-9">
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
          const panel =
            'flex min-h-16 min-w-0 items-center gap-3 rounded-lg border border-rule bg-surface p-3 md:h-full'
          return (
            <li key={title} className="relative min-w-0">
              {href ? (
                <Link href={href} className={cn(panel, 'hover:bg-tint')}>
                  {content}
                </Link>
              ) : (
                <div className={panel}>{content}</div>
              )}
              {index < stages.length - 1 ? (
                <span
                  aria-hidden="true"
                  className="ml-3 flex h-8 w-9 flex-col items-center justify-center text-brand md:absolute md:top-1/2 md:left-full md:ml-0 md:h-6 md:-translate-y-1/2 md:flex-row"
                >
                  <span className="h-2 w-px bg-rule-strong md:h-px md:w-2" />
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
