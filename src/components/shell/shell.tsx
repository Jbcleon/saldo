import { Plus } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { buttonStyles } from '../ui/button'
import { cn } from '../ui/cn'
import { SidebarNav, TabBar } from './navigation'

function Wordmark() {
  return (
    <Link href="/" translate="no" className="rounded font-semibold text-2xl text-brand tracking-tighter">
      saldo.
    </Link>
  )
}

function RegisterAction({ className }: { className?: string }) {
  return (
    <Link href="/registrar" className={cn(buttonStyles({ variant: 'primary' }), className)}>
      <Plus aria-hidden="true" className="size-5 shrink-0" />
      <span>Registrar</span>
    </Link>
  )
}

export function Shell({ children, banner }: { children: ReactNode; banner?: ReactNode }) {
  return (
    <div className="min-h-dvh md:grid md:grid-cols-[7rem_minmax(0,1fr)] xl:grid-cols-[16rem_minmax(0,1fr)]">
      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-20 focus:rounded-lg focus:bg-brand focus:px-4 focus:py-3 focus:text-on-brand"
      >
        Saltar al contenido
      </a>
      <header className="flex items-center justify-between gap-4 px-4 pt-[calc(env(safe-area-inset-top)+0.75rem)] pb-3 md:hidden">
        <Wordmark />
        <RegisterAction />
      </header>
      <header className="sticky top-0 hidden h-dvh flex-col gap-6 overflow-y-auto border-rule border-r bg-surface px-2 py-6 md:flex xl:px-4">
        <div className="text-center xl:px-3 xl:text-left">
          <Wordmark />
          <p className="mt-1 hidden text-ink-soft text-xs xl:block">Tu dinero, en perspectiva.</p>
        </div>
        <RegisterAction className="flex-col gap-1 px-2 py-2 text-xs xl:flex-row xl:text-sm" />
        <SidebarNav />
      </header>
      <div className="min-w-0 pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
        <main id="contenido" tabIndex={-1} className="mx-auto max-w-6xl px-4 pt-2 pb-28 md:px-8 md:pt-8 md:pb-12">
          {banner}
          {children}
        </main>
      </div>
      <TabBar />
    </div>
  )
}
