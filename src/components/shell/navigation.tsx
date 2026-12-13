'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '../ui/cn'
import { MORE_HREFS, SIDEBAR_ITEMS, TAB_ITEMS } from './nav-items'

export function SidebarNav() {
  const pathname = usePathname()
  return (
    <nav aria-label="Principal">
      <ul className="space-y-1.5">
        {SIDEBAR_ITEMS.map(({ href, label, short, icon: Icon }) => {
          const current = pathname === href
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  'sidebar-nav-link flex min-h-11 flex-col items-center justify-center gap-1 rounded-md px-1 py-2 text-center text-xs leading-tight hover:bg-tint xl:flex-row xl:justify-start xl:gap-2.5 xl:px-2.5 xl:text-left xl:text-sm',
                  current ? 'bg-tint font-medium text-brand' : 'text-ink-soft',
                )}
              >
                <Icon aria-hidden="true" className="size-5 shrink-0" />
                {short ? <span className="nav-label xl:hidden">{short}</span> : null}
                <span className={short ? 'nav-label sidebar-label hidden xl:inline' : 'nav-label sidebar-label'}>
                  {label}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

export function TabBar() {
  const pathname = usePathname()
  return (
    <nav
      aria-label="Principal"
      className="tab-bar fixed inset-x-0 bottom-0 z-10 border-rule border-t bg-surface pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:hidden"
    >
      <ul className="grid grid-cols-5">
        {TAB_ITEMS.map(({ href, label, icon: Icon }) => {
          const current = pathname === href || (href === '/mas' && MORE_HREFS.includes(pathname))
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  'tab-link flex min-h-14 flex-col items-center justify-center gap-1 text-xs',
                  current ? 'font-semibold text-brand' : 'text-ink-soft',
                )}
              >
                <span className={cn('rounded-md px-3 py-0.5', current && 'bg-tint')}>
                  <Icon aria-hidden="true" className="size-5" />
                </span>
                <span className="nav-label">{label}</span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
