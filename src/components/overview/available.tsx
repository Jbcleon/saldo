import type { MeasuredMoney, Overview } from '@/contracts'
import { GAP_LABEL } from '../ui/format'
import { Amount, Measured } from '../ui/money'
import { QuoteNote } from '../ui/quote-note'

const PARTS = [
  { key: 'free', label: 'Libre para gastar', swatch: 'bg-brand' },
  { key: 'reserved', label: 'Reservado', swatch: 'bg-sage' },
  { key: 'committed', label: 'Comprometido', swatch: 'bg-clay' },
] as const

const minor = (measured: MeasuredMoney) => (measured.state === 'unknown' ? null : BigInt(measured.value.minor))

/** Proporción en milésimas. Es una medida de ancho, nunca un importe. */
export function shares(overview: Pick<Overview, 'liquid' | 'free' | 'reserved' | 'committed'>): number[] | null {
  const values = [overview.liquid, ...PARTS.map((part) => overview[part.key])]
  if (values.some((value) => value.state === 'unknown')) return null
  const known = values.filter((value) => value.state !== 'unknown')
  if (known.some((value) => value.value.unit !== known[0]?.value.unit || value.value.scale !== known[0]?.value.scale))
    return null
  const total = minor(overview.liquid)
  const parts = PARTS.map((part) => minor(overview[part.key]))
  if (total === null || total <= 0n || parts.some((value) => value === null || value < 0n)) return null
  if (parts.reduce<bigint>((sum, value) => sum + (value ?? 0n), 0n) !== total) return null
  return parts.map((value) => Number(((value as bigint) * 1000n) / total))
}

export function Available({ overview }: { overview: Overview }) {
  const widths = shares(overview)
  const coverage = new Map<string, string[]>()
  for (const part of PARTS) {
    const value = overview[part.key]
    if (value.state !== 'estimated') continue
    const reason = value.reasons.map((r) => GAP_LABEL[r]).join(' y ')
    coverage.set(reason, [...(coverage.get(reason) ?? []), part.label])
  }
  const overdrawn = overview.free.state !== 'unknown' && overview.free.value.minor.startsWith('-')
  return (
    <section aria-labelledby="disponible" className="availability">
      <div className="available-total">
        <h2 id="disponible" className="font-medium text-ink-soft">
          Puedes gastar
        </h2>
        <Measured
          value={overview.free}
          className="available-amount"
          noteClassName="mt-3 max-w-xs text-ink-soft leading-relaxed"
        />
        {overdrawn ? <p className="mt-3 text-negative">Lo comprometido y reservado supera tu dinero líquido.</p> : null}
        <p className="mt-5 text-ink-soft text-sm">Después de reservas y compromisos.</p>
      </div>
      <div className="available-breakdown">
        <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-ink-soft text-sm">Tu dinero líquido</p>
          <Measured value={overview.liquid} className="font-medium text-xl tracking-tight" />
        </div>
        {widths ? (
          <div aria-hidden="true" className="mb-5 flex h-2.5 gap-1 overflow-hidden rounded-sm">
            {PARTS.map((part, index) => (
              <div key={part.key} className={part.swatch} style={{ width: `${(widths[index] ?? 0) / 10}%` }} />
            ))}
          </div>
        ) : null}
        <dl className="space-y-3">
          {PARTS.map((part) => {
            const value = overview[part.key]
            return (
              <div key={part.key} className="flex items-baseline justify-between gap-4 text-sm">
                <dt className="flex items-center gap-2.5">
                  <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${part.swatch}`} />
                  {part.label}
                </dt>
                <dd className="text-right">
                  {value.state === 'unknown' ? (
                    <Measured value={value} />
                  ) : (
                    <span className="font-medium">
                      <Amount value={value.value} />
                      {value.state === 'estimated' ? (
                        <>
                          <span aria-hidden="true"> *</span>
                          <span className="sr-only"> estimado</span>
                        </>
                      ) : null}
                    </span>
                  )}
                </dd>
              </div>
            )
          })}
        </dl>
        {[...coverage].map(([reason, labels]) => (
          <p key={reason} className="mt-4 text-ink-soft text-xs leading-relaxed">
            * {labels.join(' y ')}: estimado, {reason}.
          </p>
        ))}
        {overview.quotes.map((applied) => (
          <QuoteNote key={applied.quote.base} applied={applied} />
        ))}
      </div>
    </section>
  )
}
