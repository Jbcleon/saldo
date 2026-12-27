import type { ReactNode } from 'react'
export function PageHeader({ title, lead, children }: { title: string; lead?: string; children?: ReactNode }) {
  return (
    <header className="page-heading">
      <div className="min-w-0">
        <h1>{title}</h1>
        {lead ? <p>{lead}</p> : null}
      </div>
      {children ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:ml-auto sm:justify-end">{children}</div>
      ) : null}
    </header>
  )
}
export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-heading">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}
