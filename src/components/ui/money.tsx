import { Fragment } from 'react'
import type { MeasuredMoney, Money } from '@/contracts'
import { cn } from './cn'
import { formatMoney, GAP_LABEL } from './format'

/** Un reajuste nulo y confirmado no aporta nada; uno desconocido sí debe verse. */
export const isKnownZero = (value: MeasuredMoney) => value.state === 'known' && value.value.minor === '0'

export function Amount({ value, sign, className }: { value: Money; sign?: boolean; className?: string }) {
  const formatted = formatMoney(value, { sign: sign ?? false })
  // Un salto entre grupos no cambia el texto copiado ni la precisión del importe.
  const groups = formatted.split(/(?<=\.)/)
  return (
    <span translate="no" className={cn('amount tabular-nums', className)}>
      {groups.map((group, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: los grupos conservan su posición dentro del importe.
        <Fragment key={index}>
          {index > 0 ? <wbr /> : null}
          {group}
        </Fragment>
      ))}
    </span>
  )
}

/** Muestra la cobertura junto al importe. Lo desconocido se escribe, nunca se dibuja como cero. */
export function Measured({
  value,
  className,
  noteClassName = 'text-ink-soft',
}: {
  value: MeasuredMoney
  className?: string
  noteClassName?: string
}) {
  const note = cn('block font-normal text-sm tracking-normal', noteClassName)
  if (value.state === 'unknown') {
    return (
      <span className={cn('block', className)}>
        Sin dato
        <span className={note}>Porque {value.reasons.map((r) => GAP_LABEL[r]).join(' y ')}.</span>
      </span>
    )
  }
  return (
    <span className={cn('block', className)}>
      <Amount value={value.value} />
      {value.state === 'estimated' ? (
        <span className={note}>Estimado: {value.reasons.map((r) => GAP_LABEL[r]).join(' y ')}.</span>
      ) : null}
    </span>
  )
}
