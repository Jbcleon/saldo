import { Search, SlidersHorizontal, X } from 'lucide-react'
import Link from 'next/link'
import type { AccountSummary, MovementQuery } from '@/contracts'
import { MOVEMENT_STATUSES } from '@/contracts'
import { buttonStyles } from '../ui/button'
import { cn } from '../ui/cn'
import { DetailDialog } from '../ui/detail-dialog'
import { fieldStyles } from '../ui/form-field'
import { formatDay } from '../ui/format'
import { type Flow, flowValue } from './flow'
import { STATUS_LABEL } from './status'

const KEYS = ['accountId', 'status', 'from', 'to', 'search'] as const
const hrefFor = (query: MovementQuery, flow: Flow, omit?: string) => {
  const params = new URLSearchParams()
  for (const key of KEYS) if (key !== omit && query[key]) params.set(key, query[key])
  if (flow !== 'all') params.set('flujo', flowValue(flow))
  return params.size ? `/movimientos?${params}` : '/movimientos'
}

export function MovementFilters({
  query,
  flow = 'all',
  accounts,
  filtered,
}: {
  query: MovementQuery
  flow?: Flow
  accounts: AccountSummary[]
  filtered: boolean
}) {
  const active = [
    {
      key: 'accountId',
      value: query.accountId ? (accounts.find((a) => a.id === query.accountId)?.name ?? 'Cuenta') : null,
      label: 'Cuenta',
    },
    { key: 'status', value: query.status ? STATUS_LABEL[query.status] : null, label: 'Estado' },
    { key: 'from', value: query.from ? formatDay(query.from) : null, label: 'Desde' },
    { key: 'to', value: query.to ? formatDay(query.to) : null, label: 'Hasta' },
    { key: 'search', value: query.search, label: 'Búsqueda' },
  ].filter((item) => item.value)
  return (
    <search
      aria-label="Buscar y filtrar movimientos"
      className="movement-search rounded-xl border border-rule bg-surface p-4 sm:p-5"
    >
      <div className="grid grid-cols-2 items-stretch gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <form id="movement-search-form" action="/movimientos" className="col-span-2 min-w-0 sm:col-span-1">
          {KEYS.filter((key) => key !== 'search' && query[key]).map((key) => (
            <input key={key} type="hidden" name={key} value={query[key] ?? ''} />
          ))}
          {flow !== 'all' ? <input type="hidden" name="flujo" value={flowValue(flow)} /> : null}
          <label className="block" htmlFor="movement-search">
            <span className="sr-only">Buscar</span>
            <span className="search-input-wrap">
              <Search aria-hidden="true" className="size-4" />
              <input
                id="movement-search"
                type="search"
                name="search"
                defaultValue={query.search ?? ''}
                maxLength={120}
                autoComplete="off"
                placeholder="Buscar movimientos…"
                className={cn(fieldStyles, 'mt-0!')}
              />
            </span>
          </label>
        </form>
        <button form="movement-search-form" type="submit" className={buttonStyles({ variant: 'secondary' })}>
          Buscar
        </button>
        <DetailDialog
          title="Filtrar movimientos"
          className={buttonStyles({ variant: 'secondary' })}
          trigger={
            <>
              <SlidersHorizontal aria-hidden="true" className="size-4" />
              Filtros{active.length ? ` (${active.length})` : ''}
            </>
          }
        >
          <form action="/movimientos" className="grid gap-4 text-sm @container">
            {query.search ? <input type="hidden" name="search" value={query.search} /> : null}
            {flow !== 'all' ? <input type="hidden" name="flujo" value={flowValue(flow)} /> : null}
            <div className="grid gap-4 @[32rem]:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="filter-account">Cuenta</label>
                <select
                  id="filter-account"
                  name="accountId"
                  defaultValue={query.accountId ?? ''}
                  className={fieldStyles}
                >
                  <option value="">Todas las cuentas</option>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0">
                <label htmlFor="filter-status">Estado</label>
                <select id="filter-status" name="status" defaultValue={query.status ?? ''} className={fieldStyles}>
                  <option value="">Todos los estados</option>
                  {MOVEMENT_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {STATUS_LABEL[status]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0">
                <label htmlFor="filter-from">Desde</label>
                <input
                  id="filter-from"
                  type="date"
                  name="from"
                  defaultValue={query.from ?? ''}
                  className={fieldStyles}
                />
              </div>
              <div className="min-w-0">
                <label htmlFor="filter-to">Hasta</label>
                <input id="filter-to" type="date" name="to" defaultValue={query.to ?? ''} className={fieldStyles} />
              </div>
            </div>
            <button type="submit" className={buttonStyles({ variant: 'primary', className: 'justify-self-start' })}>
              Aplicar filtros
            </button>
            <p className="text-ink-soft">
              Abonos y cargos indican el efecto en la cuenta; también incluyen transferencias y pagos de deuda.
            </p>
          </form>
        </DetailDialog>
      </div>
      <nav aria-label="Abonos y cargos" className="flow-segments">
        {(
          [
            ['all', 'Todos'],
            ['credits', 'Abonos'],
            ['debits', 'Cargos'],
          ] as const
        ).map(([value, label]) => (
          <Link key={value} href={hrefFor(query, value)} aria-current={flow === value ? 'page' : undefined}>
            {label}
          </Link>
        ))}
      </nav>
      {active.length ? (
        <div className="active-filters">
          {active.map((item) => (
            <Link
              key={item.key}
              href={hrefFor(query, flow, item.key)}
              aria-label={`Quitar filtro ${item.label}: ${item.value}`}
            >
              {item.label}: {item.value}
              <X aria-hidden="true" className="size-3.5 shrink-0" />
            </Link>
          ))}
        </div>
      ) : null}
      {filtered ? (
        <Link href="/movimientos" className="clear-filters">
          Quitar filtros
        </Link>
      ) : null}
    </search>
  )
}
