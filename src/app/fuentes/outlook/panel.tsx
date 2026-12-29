import { Mail } from 'lucide-react'
import type { ReactNode } from 'react'

export function OutlookPanel({ action, children }: { action?: ReactNode; children: ReactNode }) {
  return (
    <section
      aria-labelledby="automation-outlook"
      className="automation-source min-w-0 overflow-hidden rounded-xl border border-rule bg-surface"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 border-rule border-b bg-paper p-4 sm:p-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-tint text-brand">
            <Mail aria-hidden="true" className="size-5" />
          </span>
          <h2 id="automation-outlook" className="font-medium text-lg">
            Outlook
          </h2>
        </div>
        {action}
      </div>
      <div className="space-y-6 p-4 sm:p-6">{children}</div>
    </section>
  )
}
