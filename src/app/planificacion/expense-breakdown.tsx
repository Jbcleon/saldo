import type { LedgerReader } from '@/application/ports'
import { BarRow } from '@/components/planning/bars'
import { formatMonth } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { Section } from '@/components/ui/page-header'
import { Notice } from '@/components/ui/states'
import type { CalendarDate, Category, Money, Movement, UnitCode } from '@/contracts'

const pageLimit = 100
const maxPages = 3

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

/** La lista junta los nombres de una clasificación dividida. Solo esos casos necesitan consultar las partes. */
async function expenseParts(reader: LedgerReader, expense: Movement, names: ReadonlyMap<string, string>) {
  if (expense.entryId && expense.category && (expense.category.includes(',') || [...expense.category].length >= 120)) {
    const detail = await reader.entryDetail(expense.entryId)
    if (!detail.ok) return null
    if (detail.value.splits.length) {
      return detail.value.splits.map(({ categoryId, amount }) => ({
        label: names.get(categoryId) ?? 'Categoría archivada',
        amount,
      }))
    }
  }
  return [
    {
      label: expense.category ?? 'Sin categoría',
      amount: { ...expense.amount, minor: (-BigInt(expense.amount.minor)).toString() },
    },
  ]
}

export async function ExpenseBreakdown({
  reader,
  from,
  to,
  categories,
}: {
  reader: LedgerReader
  from: CalendarDate
  to: CalendarDate
  categories: readonly Category[]
}) {
  const data = await readExpenses(reader, from, to)
  if (data === null) return <Notice title="Desglose no disponible">No pudimos consultar los gastos del mes.</Notice>
  if (!data.expenses.length && !data.partial) return null

  const names = new Map(categories.map(({ id, name }) => [id, name]))
  const byUnit = new Map<UnitCode, Map<string, Money>>()
  let incomplete = false
  for (let index = 0; index < data.expenses.length; index += 8) {
    const batch = await Promise.all(
      data.expenses.slice(index, index + 8).map((expense) => expenseParts(reader, expense, names)),
    )
    for (const parts of batch) {
      if (!parts) {
        incomplete = true
        continue
      }
      for (const { label, amount } of parts) {
        const group = byUnit.get(amount.unit) ?? new Map<string, Money>()
        const total = BigInt(group.get(label)?.minor ?? '0') + BigInt(amount.minor)
        group.set(label, { ...amount, minor: total.toString() })
        byUnit.set(amount.unit, group)
      }
    }
  }

  return (
    <Section title={`Gastos por categoría · ${formatMonth(from)}`}>
      <div className="space-y-5 rounded-xl border border-rule bg-paper p-4 sm:p-6">
        <p className="text-ink-soft text-sm">Gastos confirmados, antes de devoluciones.</p>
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
                {rows.map(([label, amount]) => (
                  <BarRow
                    key={label}
                    term={<span className="break-words">{label}</span>}
                    width={total ? Number((BigInt(amount.minor) * 1000n) / total) / 10 : null}
                    color="bg-brand"
                  >
                    <Amount value={amount} />
                  </BarRow>
                ))}
              </dl>
            </div>
          )
        })}
      </div>
    </Section>
  )
}
