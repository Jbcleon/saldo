import { CircleDashed, type LucideIcon, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from './cn'

export function Notice({
  title,
  children,
  icon: Icon = CircleDashed,
  tone = 'neutral',
  role,
}: {
  title: string
  children: ReactNode
  icon?: LucideIcon
  tone?: 'neutral' | 'warning'
  role?: 'alert'
}) {
  return (
    <div
      role={role}
      className={cn('flex gap-3 rounded-xl border border-rule p-4', tone === 'warning' ? 'bg-notice' : 'bg-surface')}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ink-soft" />
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        <div className="mt-1 max-w-prose text-ink-soft text-sm">{children}</div>
      </div>
    </div>
  )
}

export function LoadError({ children }: { children?: ReactNode }) {
  return (
    <Notice role="alert" tone="warning" icon={TriangleAlert} title="No pudimos cargar tus datos">
      El servicio de datos no está disponible. Tus registros no cambiaron. Vuelve a cargar la página en unos minutos.
      {children}
    </Notice>
  )
}

export function Loading() {
  return (
    <div role="status" className="animate-pulse space-y-4">
      <span className="sr-only">Cargando tus datos…</span>
      <div className="h-10 w-48 rounded-lg bg-rule" />
      <div className="h-56 rounded-2xl bg-rule" />
      <div className="h-6 w-full rounded bg-rule" />
      <div className="h-6 w-4/5 rounded bg-rule" />
    </div>
  )
}
