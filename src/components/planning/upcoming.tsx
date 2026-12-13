import type { Commitments } from '@/contracts'
import { CommitmentList } from './commitments'

const SHOWN = 5

/** Resumen del próximo mes para la portada. El detalle y lo que queda fuera de los totales está en Planificación. */
export function Upcoming({ commitments: { items, undated, unscheduled } }: { commitments: Commitments }) {
  const hidden = items.length - SHOWN
  const outside = undated.length + unscheduled.length
  return (
    <div className="space-y-3">
      {items.length > 0 ? (
        <CommitmentList items={items.slice(0, SHOWN)} />
      ) : (
        <p className="text-ink-soft text-sm">No hay pagos de tarjeta con fecha en el próximo mes.</p>
      )}
      {hidden > 0 ? <p className="text-ink-soft text-sm">Y {hidden} más.</p> : null}
      {outside > 0 ? (
        <p className="text-ink-soft text-sm">Hay deudas sin fecha de pago conocida. Revísalas en Planificación.</p>
      ) : null}
    </div>
  )
}
