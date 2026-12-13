import { ChevronRight } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { MORE_HREFS, SIDEBAR_ITEMS } from '@/components/shell/nav-items'
import { PageHeader } from '@/components/ui/page-header'

export const metadata: Metadata = { title: 'Más' }

export default function MorePage() {
  return (
    <>
      <PageHeader title="Más" />
      <ul className="divide-y divide-rule border-rule border-y">
        {SIDEBAR_ITEMS.filter((item) => MORE_HREFS.includes(item.href)).map(({ href, label, icon: Icon }) => (
          <li key={href}>
            <Link href={href} className="flex min-h-14 items-center gap-3 hover:bg-tint">
              <Icon aria-hidden="true" className="size-5 text-ink-soft" />
              <span className="flex-1">{href === '/cuentas' ? 'Cuentas y patrimonio' : label}</span>
              <ChevronRight aria-hidden="true" className="size-5 text-ink-soft" />
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}
