import type { MeasuredMoney, Overview } from '@/contracts'
import { Amount, Measured } from '../ui/money'

const PARTS = [
  { key: 'free', label: 'Libre para gastar', swatch: 'bg-mint' },
  { key: 'reserved', label: 'Reservado', swatch: 'bg-hero-soft/60' },
  { key: 'committed', label: 'Comprometido', swatch: 'bg-clay' },
] as const

const minor = (measured: MeasuredMoney) => (measured.state === 'unknown' ? null : BigInt(measured.value.minor))

/** Proporción en milésimas. Es una medida de ancho, no un importe. */
export function shares(overview: Pick<Overview, 'liquid' | 'free' | 'reserved' | 'committed'>): number[] | null {
  const total = minor(overview.liquid)
  const parts = PARTS.map((part) => minor(overview[part.key]))
  if (total === null || total <= 0n || parts.some((value) => value === null || value < 0n)) return null
  return parts.map((value) => Number(((value as bigint) * 1000n) / total))
}

/** La pregunta central del producto: de lo que hay, cuánto se puede gastar y por qué. */
export function Available({ overview }: { overview: Overview }) {
  const widths = shares(overview)
  const overdrawn = overview.free.state !== 'unknown' && overview.free.value.minor.startsWith('-')
  return (
    <section aria-labelledby="disponible" className="rounded-2xl bg-hero p-5 text-hero-ink md:p-8">
      <h2 id="disponible" className="text-hero-soft">
        Puedes gastar
      </h2>
      <Measured
        value={overview.free}
        noteClassName="mt-2 text-hero-soft"
        className="mt-1 font-medium text-[clamp(2.5rem,11vw,5.5rem)] leading-none tracking-tighter"
      />
      {overdrawn ? <p className="mt-3 font-medium">Lo comprometido y reservado supera tu dinero líquido.</p> : null}

      {widths ? (
        <div aria-hidden="true" className="mt-8 flex h-4 gap-0.5 overflow-hidden rounded-full">
          {PARTS.map((part, index) => (
            <div key={part.key} className={part.swatch} style={{ flexGrow: widths[index] }} />
          ))}
        </div>
      ) : null}

      <dl className="mt-4 divide-y divide-hero-rule">
        {PARTS.map((part) => {
          const value = overview[part.key]
          return (
            <div key={part.key} className="flex items-baseline justify-between gap-4 py-2">
              <dt className="flex items-center gap-2">
                <span aria-hidden="true" className={`size-3 shrink-0 rounded-sm ${part.swatch}`} />
                {part.label}
              </dt>
              <dd className="text-right">{value.state === 'unknown' ? 'Sin dato' : <Amount value={value.value} />}</dd>
            </div>
          )
        })}
        <div className="flex items-baseline justify-between gap-4 py-3 font-semibold">
          <dt>Dinero líquido en total</dt>
          <dd className="text-right">
            <Measured value={overview.liquid} noteClassName="text-hero-soft" />
          </dd>
        </div>
      </dl>
    </section>
  )
}
