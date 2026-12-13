import { Info } from 'lucide-react'
import type { ReactNode } from 'react'

/** Texto de consulta, plegado. `details` nativo: funciona con teclado y lector de pantalla sin JavaScript. */
export function Detail({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <details className="detail">
      <summary className="detail-summary">
        <Info aria-hidden="true" className="size-3.5 shrink-0" />
        {label}
      </summary>
      <div className="detail-body">{children}</div>
    </details>
  )
}
