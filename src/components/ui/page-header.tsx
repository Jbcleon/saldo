import type { ReactNode } from 'react'

export function PageHeader({ title, lead, children }: { title: string; lead?: string; children?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 pb-8">
      <div className="min-w-0">
        <h1 className="font-semibold text-3xl tracking-tight md:text-4xl">{title}</h1>
        {lead ? <p className="mt-2 max-w-prose text-ink-soft">{lead}</p> : null}
      </div>
      {children}
    </header>
  )
}

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-rule border-t pt-6">
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 className="font-semibold text-xl tracking-tight">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}
