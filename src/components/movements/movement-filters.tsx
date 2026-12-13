import { ChevronDown, Search, SlidersHorizontal } from 'lucide-react'
import Link from 'next/link'
import type { AccountSummary, MovementQuery } from '@/contracts'
import { MOVEMENT_STATUSES } from '@/contracts'
import { buttonStyles } from '../ui/button'
import { fieldStyles } from '../ui/form-field'
import { STATUS_LABEL } from './status'

export function MovementFilters({
  query,
  accounts,
  filtered,
}: {
  query: MovementQuery
  accounts: AccountSummary[]
  filtered: boolean
}) {
  const activeCount = [query.accountId, query.status, query.from, query.to].filter(Boolean).length
  return (
    <search className="movement-search">
      <form action="/movimientos" className="movement-filters">
        <div className="search-toolbar">
          <label className="search-label" htmlFor="movement-search">
            Buscar
            <span className="search-input-wrap">
              <Search aria-hidden="true" className="size-4" />
              <input
                id="movement-search"
                type="search"
                name="search"
                defaultValue={query.search ?? ''}
                maxLength={120}
                autoComplete="off"
                placeholder="Comercio o categoría…"
                className={fieldStyles}
              />
            </span>
          </label>
          <button type="submit" className={buttonStyles({ variant: 'primary' })}>
            Filtrar
          </button>
          {filtered ? (
            <Link href="/movimientos" className={buttonStyles({ variant: 'quiet' })}>
              Quitar filtros
            </Link>
          ) : null}
        </div>
        <details open={activeCount > 0} className="filter-disclosure">
          <summary>
            <SlidersHorizontal aria-hidden="true" className="size-4" />
            <span>Cuenta, estado y fechas{activeCount > 0 ? ` (${activeCount})` : ''}</span>
          </summary>
          <div className="filter-fields">
            <div className="filter-select">
              <label htmlFor="filter-account">Cuenta</label>
              <span className="select-input-wrap">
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
                <ChevronDown aria-hidden="true" className="size-4" />
              </span>
            </div>
            <div className="filter-select">
              <label htmlFor="filter-status">Estado</label>
              <span className="select-input-wrap">
                <select id="filter-status" name="status" defaultValue={query.status ?? ''} className={fieldStyles}>
                  <option value="">Todos los estados</option>
                  {MOVEMENT_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {STATUS_LABEL[status]}
                    </option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="size-4" />
              </span>
            </div>
            <div>
              <label htmlFor="filter-from">Desde</label>
              <input id="filter-from" type="date" name="from" defaultValue={query.from ?? ''} className={fieldStyles} />
            </div>
            <div>
              <label htmlFor="filter-to">Hasta</label>
              <input id="filter-to" type="date" name="to" defaultValue={query.to ?? ''} className={fieldStyles} />
            </div>
          </div>
        </details>
      </form>
    </search>
  )
}
