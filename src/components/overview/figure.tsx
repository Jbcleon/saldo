import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import type { MeasuredMoney } from '@/contracts'
import { DetailDialog } from '../ui/detail-dialog'
import { GAP_LABEL } from '../ui/format'
import { Measured } from '../ui/money'

/** Qué falta o por qué la cifra es aproximada. Lo desconocido nunca se presenta como cero. */
export function coverageOf(value: MeasuredMoney): string | null {
  if (value.state === 'known') return null
  const reasons = value.reasons.map((reason) => GAP_LABEL[reason]).join(' y ')
  return value.state === 'unknown' ? `Sin dato porque ${reasons}.` : `Estimado porque ${reasons}.`
}

/** La fila abre el desglose sin desplazar el resumen financiero. */
export function Figure({
  label,
  value,
  swatch,
  children,
}: {
  label: string
  value: MeasuredMoney
  swatch?: string
  children: ReactNode
}) {
  const coverage = coverageOf(value)
  return (
    <DetailDialog
      title={label}
      className="figure-summary"
      trigger={
        <>
          <span className="flex items-center gap-2.5">
            {swatch ? <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${swatch}`} /> : null}
            {label}
            <ChevronRight aria-hidden="true" className="figure-chevron size-3.5 shrink-0 text-ink-soft" />
          </span>
          <span className="text-right">
            <Measured value={value} className="font-medium" plain />
          </span>
        </>
      }
    >
      <div className="space-y-3 text-ink-soft">
        {children}
        {coverage ? <p className="mt-2">{coverage}</p> : null}
      </div>
    </DetailDialog>
  )
}
