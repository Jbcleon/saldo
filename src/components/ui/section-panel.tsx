import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

export function SectionPanel({
  title,
  icon: Icon,
  action,
  children,
}: {
  title: string
  icon: LucideIcon
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="min-w-0 rounded-xl border border-rule">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-t-xl border-rule border-b bg-paper px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-md bg-tint text-brand">
            <Icon aria-hidden="true" className="size-5" />
          </span>
          <h2 className="min-w-0 break-words font-medium">{title}</h2>
        </div>
        {action}
      </header>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  )
}
