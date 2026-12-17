'use client'

import { X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import type { ReactNode } from 'react'
import { cn } from './cn'

/** Consulta modal: foco contenido, Escape y devolución del foco al control de origen. */
export function DetailDialog({
  title,
  trigger,
  className,
  children,
}: {
  title: ReactNode
  trigger: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <button type="button" className={cn('detail-dialog-trigger', className)}>
          {trigger}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="detail-dialog-overlay" />
        <Dialog.Content className="detail-dialog" aria-modal="true" aria-describedby={undefined}>
          <div className="detail-dialog-header">
            <Dialog.Title className="text-xl font-medium">{title}</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="detail-dialog-close" aria-label="Cerrar detalle">
                <X aria-hidden="true" className="size-5" />
              </button>
            </Dialog.Close>
          </div>
          <div className="detail-dialog-body">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
