import { Info } from 'lucide-react'
import type { ReactNode } from 'react'
import { DetailDialog } from './detail-dialog'

/** Texto de consulta en diálogo, sin desplazar el contenido de la página. */
export function Detail({
  label,
  children,
  compact = false,
}: {
  label: ReactNode
  children: ReactNode
  compact?: boolean
}) {
  return (
    <DetailDialog
      title={label}
      presentation={compact ? 'popover' : 'dialog'}
      className="detail-summary"
      trigger={
        <>
          <Info aria-hidden="true" className="size-3.5 shrink-0" />
          {label}
        </>
      }
    >
      {children}
    </DetailDialog>
  )
}
