import { Fragment } from 'react'
import type { MeasuredMoney, Money } from '@/contracts'
import { cn } from './cn'
import { Detail } from './detail'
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

/**
 * La cifra y una marca breve de su cobertura; el motivo queda en el detalle. Lo desconocido se escribe, nunca se dibuja como
 * cero. `plain` es para dentro de un enlace, donde no puede haber un control: el motivo lo lee solo el lector de pantalla.
 */
export function Measured({
  value,
  className,
  plain = false,
}: {
  value: MeasuredMoney
  className?: string
  plain?: boolean
}) {
  const Box = plain ? 'span' : 'div'
  if (value.state === 'known') {
    return (
      <Box className={cn('block', className)}>
        <Amount value={value.value} />
      </Box>
    )
  }
  const reasons = value.reasons.map((r) => GAP_LABEL[r]).join(' y ')
  const unknown = value.state === 'unknown'
  const note = `${unknown ? 'Porque' : 'Estimado:'} ${reasons}.`
  const mark = unknown ? 'Por qué' : 'Estimado'
  return (
    <Box className={cn('block', className)}>
      {unknown ? 'Sin dato' : <Amount value={value.value} />}
      {plain ? (
        <span className="block font-normal text-ink-soft text-sm tracking-normal">
          {unknown ? null : <span aria-hidden="true">Estimado</span>}
          <span className="sr-only">{note}</span>
        </span>
      ) : (
        <span className="block font-normal text-sm tracking-normal">
          <Detail label={mark} compact>
            {note}
          </Detail>
        </span>
      )}
    </Box>
  )
}
