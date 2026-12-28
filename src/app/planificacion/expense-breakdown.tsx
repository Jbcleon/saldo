import { ChartBar } from 'lucide-react'
import type { LedgerReader } from '@/application/ports'
import { BarRow } from '@/components/planning/bars'
import { formatMonth } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { SectionPanel } from '@/components/ui/section-panel'
import { Notice } from '@/components/ui/states'
import type { CalendarDate, Category, CategoryId, Money, Movement, UnitCode } from '@/contracts'

const pageLimit = 100
const maxPages = 3
const shareFormat = new Intl.NumberFormat('es-CL', { style: 'percent', maximumFractionDigits: 1 })

async function readExpenses(reader: LedgerReader, from: CalendarDate, to: CalendarDate) {
  const expenses: Movement[] = []
  let cursor: string | null = null
  for (let index = 0; index < maxPages; index++) {
    const page = await reader.movements({
      accountId: null,
      status: 'confirmed',
      from,
      to,
      search: null,
      cursor,
      limit: pageLimit,
    })
    if (!page.ok) return null
    expenses.push(
      ...page.value.items.filter(
        ({ kind, entryId, amount }) => kind === 'expense' && entryId && BigInt(amount.minor) < 0n,
      ),
    )
    cursor = page.value.nextCursor
    if (cursor === null) break
  }
  return { expenses, partial: cursor !== null }
}

type ExpensePart = { categoryId: CategoryId | null; amount: Money }

async function expenseParts(
  reader: LedgerReader,
  expense: Movement,
  uniqueNames: ReadonlyMap<string, CategoryId | null>,
): Promise<ExpensePart[] | null> {
  const amount = { ...expense.amount, minor: (-BigInt(expense.amount.minor)).toString() }
  if (!expense.category) return [{ categoryId: null, amount }]

  // La lista concatena las categorías de un gasto dividido. Solo confiamos en un nombre inequívoco e íntegro.
  const categoryId = uniqueNames.get(expense.category)
  if (categoryId && !expense.category.includes(',') && [...expense.category].length < 120) {
    return [{ categoryId, amount }]
  }
  if (!expense.entryId) return null
  const detail = await reader.entryDetail(expense.entryId)
  return detail.ok ? detail.value.splits : null
}

export async function ExpenseBreakdown({
  reader,
  from,
  to,
  categories,
  statementExpense = '0',
}: {
  reader: LedgerReader
  from: CalendarDate
  to: CalendarDate
  categories: readonly Category[]
  statementExpense?: string | undefined
}) {
  const [data, historical] = await Promise.all([
    readExpenses(reader, from, to),
    statementExpense !== '0' ? reader.statementExpensesByCategory?.({ from, to }) : undefined,
  ])
  if (data === null) return <Notice title="Desglose no disponible">No pudimos consultar los gastos del mes.</Notice>
  if (statementExpense !== '0' && !historical?.ok) {
    return <Notice title="Desglose no disponible">No pudimos consultar las categorías de cartola del mes.</Notice>
  }
  if (!data.expenses.length && !data.partial && !(historical?.ok && historical.value.length)) return null

  const byId = new Map(categories.map((category) => [category.id, category]))
  const uniqueNames = new Map<string, CategoryId | null>()
  for (const { id, name } of categories) {
    uniqueNames.set(name, uniqueNames.has(name) ? null : id)
  }
  const categoryLabel = (id: CategoryId | null) => {
    if (!id) return 'Sin categoría'
    const category = byId.get(id)
    if (!category) return 'Categoría no disponible'
    const parent = category.parentId ? byId.get(category.parentId) : undefined
    return parent ? `${parent.name} / ${category.name}` : category.name
  }
  const byUnit = new Map<UnitCode, Map<CategoryId | null, Money>>()
  if (historical?.ok) {
    const assigned = historical.value
    byUnit.set('CLP', new Map(assigned.map(({ categoryId, minor }) => [categoryId, { unit: 'CLP', scale: 0, minor }])))
  }
  let incomplete = false
  for (let index = 0; index < data.expenses.length; index += 8) {
    const batch = await Promise.all(
      data.expenses.slice(index, index + 8).map((expense) => expenseParts(reader, expense, uniqueNames)),
    )
    for (const parts of batch) {
      if (!parts) {
        incomplete = true
        continue
      }
      for (const { categoryId, amount } of parts) {
        const group = byUnit.get(amount.unit) ?? new Map<CategoryId | null, Money>()
        const total = BigInt(group.get(categoryId)?.minor ?? '0') + BigInt(amount.minor)
        group.set(categoryId, { ...amount, minor: total.toString() })
        byUnit.set(amount.unit, group)
      }
    }
  }

  return (
    <SectionPanel title={`Gastos por categoría · ${formatMonth(from)}`} icon={ChartBar}>
      <div className="space-y-5">
        <p className="text-ink-soft text-sm">
          {statementExpense === '0'
            ? 'Gastos confirmados, antes de devoluciones.'
            : 'Gastos confirmados y de cartolas históricas, antes de devoluciones.'}
        </p>
        {data.partial ? (
          <p className="text-ink-soft text-sm">
            Incluye los gastos entre los {maxPages * pageLimit} movimientos confirmados más recientes del mes.
          </p>
        ) : null}
        {incomplete ? (
          <p className="text-ink-soft text-sm">Faltan gastos cuyas categorías no se pudieron consultar.</p>
        ) : null}
        {[...byUnit].map(([unit, amounts]) => {
          const rows = [...amounts].sort(([, first], [, second]) =>
            BigInt(first.minor) > BigInt(second.minor) ? -1 : BigInt(first.minor) < BigInt(second.minor) ? 1 : 0,
          )
          const total = rows.reduce((sum, [, amount]) => sum + BigInt(amount.minor), 0n)
          return (
            <div key={unit} className="space-y-4">
              <h3 className="font-medium">{unit}</h3>
              <dl className="space-y-4">
                {rows.map(([id, amount]) => {
                  const share = total ? Number((BigInt(amount.minor) * 1000n) / total) / 1000 : null
                  return (
                    <BarRow
                      key={id ?? 'uncategorized'}
                      term={<span className="break-words">{categoryLabel(id)}</span>}
                      width={share === null ? null : share * 100}
                      color="bg-brand"
                    >
                      <span className="flex flex-wrap items-baseline justify-end gap-x-2">
                        <Amount value={amount} />
                        {share === null ? null : (
                          <span className="text-ink-soft text-xs">{shareFormat.format(share)}</span>
                        )}
                      </span>
                    </BarRow>
                  )
                })}
              </dl>
            </div>
          )
        })}
      </div>
    </SectionPanel>
  )
}
