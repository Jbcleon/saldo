import { Info } from 'lucide-react'
import type { ReactNode } from 'react'
import { DetailDialog } from './detail-dialog'

/** Texto de consulta en diálogo, sin desplazar el contenido de la página. */
export function Detail({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <DetailDialog
      title={label}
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
