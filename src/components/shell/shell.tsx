import { Plus } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { buttonStyles } from '../ui/button'
import { cn } from '../ui/cn'
import { SidebarNav, TabBar } from './navigation'

function Wordmark() {
  return (
    <Link href="/" translate="no" className="wordmark">
      saldo<span>.</span>
    </Link>
  )
}
function RegisterAction({ className }: { className?: string }) {
  return (
    <Link href="/registrar" className={cn(buttonStyles({ variant: 'secondary' }), 'register-action', className)}>
      <Plus aria-hidden="true" className="size-4 shrink-0" />
      <span>Registrar</span>
    </Link>
  )
}
export function Shell({ children, banner, space }: { children: ReactNode; banner?: ReactNode; space: string }) {
  return (
    <div className="app-shell">
      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-20 focus:rounded-lg focus:bg-brand focus:px-4 focus:py-3 focus:text-on-brand"
      >
        Saltar al contenido
      </a>
      <header className="mobile-header">
        <Wordmark />
        <RegisterAction />
      </header>
      <header className="sidebar">
        <div className="sidebar-brand">
          <Wordmark />
          <p>Tu dinero, en perspectiva.</p>
        </div>
        <SidebarNav />
        <RegisterAction />
        <div className="sidebar-footer">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-brand" />
          <span>{space}</span>
        </div>
      </header>
      <div className="workspace">
        <main id="contenido" tabIndex={-1} className="workspace-content">
          {banner}
          {children}
        </main>
      </div>
      <TabBar />
    </div>
  )
}
