import type { ReactNode } from 'react'
import type { MeasuredMoney } from '@/contracts'

/**
 * Ancho de cada barra respecto de la de mayor tamaño, en porcentaje. Es una medida de dibujo, nunca un importe. Un valor
 * negativo mide su tamaño: quien dibuja debe distinguirlo. Sin dato o en otra unidad no hay barra.
 */
export function barsOf(values: readonly MeasuredMoney[]): (number | null)[] {
  const unit = values.find((value) => value.state !== 'unknown')?.value.unit
  const minors = values.map((value) => {
    if (value.state === 'unknown' || value.value.unit !== unit) return null
    const minor = BigInt(value.value.minor)
    return minor < 0n ? -minor : minor
  })
  const largest = minors.reduce<bigint>((max, minor) => (minor !== null && minor > max ? minor : max), 0n)
  return minors.map((minor) => (minor === null || largest === 0n ? null : Number((minor * 1000n) / largest) / 10))
}

export function Bar({ width, color = 'bg-brand' }: { width: number | null; color?: string }) {
  if (width === null) return null
  return (
    <div aria-hidden="true" className="h-1.5 rounded-sm bg-paper">
      <div className={`h-full rounded-sm ${color}`} style={{ width: `${width}%` }} />
    </div>
  )
}

/** Término y valor de una lista de definiciones, con su barra debajo. Va directo dentro de un `dl`. */
export function BarRow({
  term,
  children,
  width,
  color,
}: {
  term: ReactNode
  children: ReactNode
  width: number | null
  color?: string
}) {
  return (
    <div className="grid grid-cols-[1fr_auto] items-baseline gap-x-4 gap-y-1.5">
      <dt>{term}</dt>
      <dd className="text-right">{children}</dd>
      {width === null ? null : (
        <dd className="col-span-2">
          <Bar width={width} {...(color ? { color } : {})} />
        </dd>
      )}
    </div>
  )
}
