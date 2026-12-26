'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'
import { ACCESS_ROUTES } from '@/contracts/access-routes'
import { SidebarNav, TabBar } from './navigation'

function Wordmark({ href = '/' }: { href?: string }) {
  return (
    <Link href={href} translate="no" className="wordmark">
      saldo<span>.</span>
    </Link>
  )
}
export function Shell({
  children,
  banner,
  space,
  privateSpace = false,
  candidate = false,
}: {
  children: ReactNode
  banner?: ReactNode
  space?: string | undefined
  privateSpace?: boolean
  candidate?: boolean
}) {
  const pathname = usePathname()
  const accessOnly = candidate || (privateSpace && (ACCESS_ROUTES as readonly string[]).includes(pathname))
  if (accessOnly)
    return (
      <div className="access-shell">
        <header className="access-header">
          <Wordmark href={candidate ? '/comenzar' : '/'} />
        </header>
        <main id="contenido" tabIndex={-1} className="access-content">
          {banner}
          {children}
        </main>
      </div>
    )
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
      </header>
      <header className="sidebar">
        <div className="sidebar-brand">
          <Wordmark />
          <p>Tu dinero, en perspectiva.</p>
        </div>
        <SidebarNav />
        {space ? (
          <div className="sidebar-footer">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-brand" />
            <span>{space}</span>
          </div>
        ) : null}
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
