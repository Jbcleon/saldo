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
      <ul className="divide-y divide-rule rounded-xl border border-rule">
        {SIDEBAR_ITEMS.filter((item) => MORE_HREFS.includes(item.href)).map(({ href, label, icon: Icon }) => (
          <li key={href} className="first:rounded-t-xl last:rounded-b-xl">
            <Link
              href={href}
              className="flex min-h-16 items-center gap-3 rounded-[inherit] px-4 py-3 hover:bg-paper sm:px-5"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-md bg-tint text-brand">
                <Icon aria-hidden="true" className="size-5" />
              </span>
              <span className="min-w-0 flex-1 break-words font-medium">
                {href === '/cuentas' ? 'Cuentas y patrimonio' : label}
              </span>
              <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-brand" />
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}
