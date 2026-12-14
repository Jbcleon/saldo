import Link from 'next/link'
import { cn } from '@/components/ui/cn'
import { HORIZONS, type Horizon } from '@/contracts'

export function HorizonNav({ path, horizon }: { path: string; horizon: Horizon }) {
  return (
    <nav aria-label="Horizonte" className="inline-flex max-w-full flex-wrap gap-1 rounded-lg bg-paper p-1">
      {HORIZONS.map((value) => (
        <Link
          key={value}
          href={`${path}?meses=${value}`}
          aria-current={value === horizon ? 'true' : undefined}
          className={cn(
            'flex min-h-11 items-center rounded-md px-4 text-sm',
            value === horizon ? 'bg-surface font-medium text-brand' : 'hover:bg-tint',
          )}
        >
          {value === 1 ? '1 mes' : `${value} meses`}
        </Link>
      ))}
    </nav>
  )
}
