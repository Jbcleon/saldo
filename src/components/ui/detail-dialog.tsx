'use client'

import { X } from 'lucide-react'
import { Dialog, Popover } from 'radix-ui'
import { type ReactNode, useId } from 'react'
import { cn } from './cn'

/** Consulta modal: foco contenido, Escape y devolución del foco al control de origen. */
export function DetailDialog({
  title,
  trigger,
  className,
  children,
  presentation = 'dialog',
  defaultOpen = false,
}: {
  presentation?: 'dialog' | 'popover'
  defaultOpen?: boolean
  title: ReactNode
  trigger: ReactNode
  className?: string
  children: ReactNode
}) {
  const titleId = useId()
  if (presentation === 'popover')
    return (
      <Popover.Root defaultOpen={defaultOpen}>
        <Popover.Trigger asChild>
          <button type="button" className={cn('detail-dialog-trigger', className)}>
            {trigger}
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="detail-popover"
            aria-labelledby={titleId}
            sideOffset={8}
            align="start"
            collisionPadding={16}
          >
            <div className="detail-dialog-header">
              <h2 id={titleId} className="font-medium">
                {title}
              </h2>
              <Popover.Close asChild>
                <button type="button" className="detail-dialog-close" aria-label="Cerrar detalle">
                  <X aria-hidden="true" className="size-5" />
                </button>
              </Popover.Close>
            </div>
            <div className="detail-dialog-body">{children}</div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    )
  return (
    <Dialog.Root defaultOpen={defaultOpen}>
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
