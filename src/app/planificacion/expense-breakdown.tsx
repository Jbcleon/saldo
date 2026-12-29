import { ChartBar } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import type { LedgerReader } from '@/application/ports'
import { Bar } from '@/components/planning/bars'
import { buttonStyles } from '@/components/ui/button'
import { Detail } from '@/components/ui/detail'
import { formatFullDay, formatMonth } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { SectionPanel } from '@/components/ui/section-panel'
import { Notice } from '@/components/ui/states'
import { type CalendarDate, type Category, ExpenseReportQuerySchema } from '@/contracts'
import { expenseCategoryAnchor } from '../movimientos/return-to'

const rangeFormat = new Intl.DateTimeFormat('es-CL', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})
const shareFormat = new Intl.NumberFormat('es-CL', { style: 'percent', maximumFractionDigits: 1 })

function previousPeriod(from: CalendarDate, to: CalendarDate) {
  const [year, month] = from.split('-').map(Number)
  if (!year || !month) return null
  const days = Number(to.slice(8))
  const daysThisMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const daysPreviousMonth = new Date(Date.UTC(year, month - 1, 0)).getUTCDate()
  if (days !== daysThisMonth && days > daysPreviousMonth) return null
  const date = (day: number) => new Date(Date.UTC(year, month - 2, day)).toISOString().slice(0, 10)
  return { from: date(1), to: date(days === daysThisMonth ? daysPreviousMonth : days) }
}

export async function ExpenseBreakdown({
  reader,
  from,
  to,
  categories,
  months,
  horizon,
  params,
  monthControl,
}: {
  reader: LedgerReader
  from: CalendarDate
  to: CalendarDate
  categories: readonly Category[]
  months: readonly CalendarDate[]
  horizon: number | null
  monthControl?: ReactNode
  params: { category: string | null; unit: string | null; page: number }
}) {
  const basic = { from, to, category: null, unit: null, page: 1 }
  const parsed = ExpenseReportQuerySchema.safeParse({ from, to, ...params })
  const query = parsed.success ? parsed.data : basic
  const priorPeriod = previousPeriod(from, to)
  const [report, prior] = await Promise.all([
    reader.expenseReport?.(query),
    priorPeriod && months.includes(priorPeriod.from) ? reader.expenseReport?.({ ...basic, ...priorPeriod }) : null,
  ])
  const labels = new Map<string, Category>(categories.map((category) => [category.id, category]))
  const label = (id: string | null) => {
    if (!id) return 'Sin categoría'
    const category = labels.get(id)
    if (!category) return 'Categoría no disponible'
    const parent = category.parentId ? labels.get(category.parentId) : null
    return parent ? `${parent.name} / ${category.name}` : category.name
  }
  const href = (category?: string, unit?: string, page = 1) => {
    const search = new URLSearchParams({ mes: from.slice(0, 7) })
    if (horizon !== null) search.set('meses', String(horizon))
    if (category && unit) {
      search.set('categoria', category)
      search.set('moneda', unit)
      if (page > 1) search.set('pagGastos', String(page))
    }
    const anchor = category && unit ? expenseCategoryAnchor(unit, category) : 'gastos'
    return `/planificacion?${search}#${anchor}`
  }
  const groups = report?.ok ? report.value.groups : []
  const units = [...new Set(groups.map(({ amount }) => amount.unit))]
  return (
    <div id="gastos" className="scroll-mt-6">
      <SectionPanel title="Gastos por categoría" icon={ChartBar} action={monthControl}>
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <p className="font-medium">{rangeFormat.formatRange(new Date(from), new Date(to))}</p>
          <Detail label="Qué incluye">
            <p>Compras registradas y gastos de cartola antes de devoluciones.</p>
          </Detail>
        </div>
        {!report?.ok ? (
          <Notice title="Desglose no disponible">No pudimos consultar los gastos de este período.</Notice>
        ) : !groups.length ? (
          <Notice title="Sin compras en el período">Elige otro mes para explorar sus categorías.</Notice>
        ) : (
          units.map((unit) => {
            const rows = groups.filter(({ amount }) => amount.unit === unit)
            const first = rows[0]
            if (!first) return null
            const total = rows.reduce((sum, row) => sum + BigInt(row.amount.minor), 0n)
            const history = rows.reduce((sum, row) => sum + BigInt(row.historical.minor), 0n)
            const previous = prior?.ok ? prior.value.groups.filter(({ amount }) => amount.unit === unit) : []
            const before = previous.reduce((sum, row) => sum + BigInt(row.amount.minor), 0n)
            const beforeHistory = previous.reduce((sum, row) => sum + BigInt(row.historical.minor), 0n)
            const comparable =
              before > 0n && beforeHistory > 0n === history > 0n && before > beforeHistory === total > history
            const change = total - before
            const mainChange = rows
              .map((row) => ({
                id: row.categoryId,
                delta:
                  BigInt(row.amount.minor) -
                  BigInt(previous.find(({ categoryId }) => categoryId === row.categoryId)?.amount.minor ?? '0'),
              }))
              .reduce((largest, row) => (row.delta > largest.delta ? row : largest), {
                id: null as string | null,
                delta: 0n,
              })
            const selected =
              query.unit === unit
                ? rows.find(({ categoryId }) => (categoryId ?? 'sin-categoria') === query.category)
                : undefined
            const visible = rows.filter((row, index) => index < 5 || row.categoryId === null || row === selected)
            const other = rows.filter((row) => !visible.includes(row))
            return (
              <section key={unit} className="border-rule border-t py-5">
                <h3 className="text-ink-soft text-sm">Gastado en {unit === 'CLF' ? 'UF' : unit}</h3>
                <Amount
                  value={{ ...first.amount, minor: total.toString() }}
                  className="block font-semibold text-3xl tracking-tight"
                />
                {history > 0n ? (
                  <p className="mt-1 text-sm">
                    Incluye <Amount value={{ ...first.amount, minor: history.toString() }} /> de cartolas.
                  </p>
                ) : null}
                {comparable && priorPeriod ? (
                  <p className="mt-2 flex flex-wrap items-baseline gap-x-1.5 text-ink-soft text-sm">
                    <Amount
                      value={{ ...first.amount, minor: change.toString() }}
                      sign
                      className="font-medium text-ink"
                    />
                    <span>frente al mismo tramo de {formatMonth(priorPeriod.from)}.</span>
                    {change > 0n && mainChange.delta > 0n ? <> {label(mainChange.id)} tuvo el mayor aumento.</> : null}
                  </p>
                ) : null}
                {[visible, other].map((list, index) => {
                  if (!list.length) return null
                  const items = (
                    <ul key={index === 0 ? 'principales' : 'otras'} className="mt-4 divide-y divide-rule">
                      {list.map(({ categoryId, amount, count }) => {
                        const key = categoryId ?? 'sin-categoria'
                        const active = selected?.categoryId === categoryId
                        const share = total > 0n ? Number((BigInt(amount.minor) * 1000n) / total) / 1000 : 0
                        return (
                          <li
                            key={key}
                            id={expenseCategoryAnchor(unit, key)}
                            tabIndex={-1}
                            className="scroll-mt-6 pb-3"
                          >
                            <Link
                              href={active ? href() : href(key, unit)}
                              aria-current={active ? 'true' : undefined}
                              className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 rounded-md py-2 font-medium hover:text-brand"
                            >
                              <span className="min-w-0 break-words">{label(categoryId)}</span>
                              <span className="ml-auto flex flex-wrap items-baseline justify-end gap-2">
                                <Amount value={amount} />
                                <span className="text-ink-soft text-sm">{shareFormat.format(share)}</span>
                                <span aria-hidden="true">{active ? '−' : '+'}</span>
                                <span className="sr-only">
                                  {active ? 'Cerrar' : 'Ver'} compras de {label(categoryId)}
                                </span>
                              </span>
                            </Link>
                            <Bar width={share * 100} />
                            {active ? (
                              <div className="mt-3 rounded-lg bg-paper px-4 py-3">
                                <p className="text-ink-soft text-sm">
                                  {count} {count === 1 ? 'compra' : 'compras'}
                                  {query.page > 1 ? `, página ${query.page}` : ''}
                                </p>
                                <ul className="mt-2 divide-y divide-rule">
                                  {report.value.items.map((item) => {
                                    const target = item.source === 'statement' ? 'cartola/' : ''
                                    const back = new URLSearchParams({ volver: href(key, unit, query.page) })
                                    return (
                                      <li key={`${item.source}:${item.id}`}>
                                        <Link
                                          href={`/movimientos/${target}${item.id}?${back}`}
                                          className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 py-2 hover:text-brand"
                                        >
                                          <span>
                                            <span className="block break-words">{item.description}</span>
                                            <small>
                                              {formatFullDay(item.date)}
                                              {item.source === 'statement' ? ', cartola' : ''}
                                            </small>
                                          </span>
                                          <Amount value={item.amount} />
                                        </Link>
                                      </li>
                                    )
                                  })}
                                </ul>
                                {query.page > 1 || count > query.page * 15 ? (
                                  <nav
                                    className="mt-3 flex flex-wrap gap-2"
                                    aria-label="Páginas de compras de la categoría"
                                  >
                                    {query.page > 1 ? (
                                      <Link href={href(key, unit, query.page - 1)} className={buttonStyles()}>
                                        Anterior
                                      </Link>
                                    ) : null}
                                    {count > query.page * 15 ? (
                                      <Link href={href(key, unit, query.page + 1)} className={buttonStyles()}>
                                        Siguiente
                                      </Link>
                                    ) : null}
                                  </nav>
                                ) : null}
                              </div>
                            ) : null}
                          </li>
                        )
                      })}
                    </ul>
                  )
                  return index === 0 ? (
                    <div key="principales">{items}</div>
                  ) : (
                    <details key="otras">
                      <summary className="disclosure-trigger">Ver otras categorías ({other.length})</summary>
                      {items}
                    </details>
                  )
                })}
              </section>
            )
          })
        )}
      </SectionPanel>
    </div>
  )
}
