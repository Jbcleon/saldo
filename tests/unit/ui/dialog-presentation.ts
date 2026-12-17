import type { ReactNode } from 'react'
import { vi } from 'vitest'

// Estos casos comprueban cifras y textos de presentación con renderToStaticMarkup, sin DOM. El portal real y su
// interacción (foco, cierre y visibilidad) se prueban con WebKit en dialogs.spec.ts y journeys.spec.ts.
vi.mock('@/components/ui/detail-dialog', async () => {
  const { createElement } = await import('react')
  return {
    DetailDialog: ({ trigger, className, children }: { trigger: ReactNode; className?: string; children: ReactNode }) =>
      createElement(
        'section',
        null,
        createElement('button', { type: 'button', className, 'aria-haspopup': 'dialog' }, trigger),
        createElement('div', null, children),
      ),
  }
})
