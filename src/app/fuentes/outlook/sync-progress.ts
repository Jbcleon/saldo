import type { FormState } from '@/components/forms/state'

export type OutlookProgress = {
  detected: string
  lastSyncedAt: string | null
  running: boolean
  error: 'unauthorized' | 'unavailable' | null
}

export type ReceiptResult =
  { status: 'prepared'; received: number; hasMore: boolean } | { status: 'error'; message: string }

const MAX_WAIT_MS = 90_000

export async function waitForOutlook(
  initial: OutlookProgress,
  check: () => Promise<OutlookProgress | null>,
  signal: AbortSignal | undefined,
  scheduledAt = Date.now(),
) {
  const deadline = scheduledAt + MAX_WAIT_MS
  let latest = initial
  let seenWorking = initial.running || !initial.error
  while (!signal?.aborted && Date.now() < deadline) {
    latest = (await check()) ?? latest
    if (latest.lastSyncedAt && latest.lastSyncedAt !== initial.lastSyncedAt) {
      return { state: 'complete', detected: latest.detected } as const
    }
    seenWorking ||= latest.running || !latest.error
    if (latest.error && (seenWorking || latest.error !== initial.error)) {
      return { state: 'failed', detected: latest.detected } as const
    }
    // Consultar más seguido mientras el proceso ya está leyendo Outlook.
    const wait = Math.min(latest.running ? 4_000 : 10_000, deadline - Date.now())
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  }
  return { state: 'waiting', detected: latest.detected } as const
}

export function outlookResult(received: number, following: string): FormState {
  const message =
    received === 1
      ? 'Hay un movimiento nuevo por confirmar.'
      : received > 1
        ? `Hay ${received.toLocaleString('es-CL')} movimientos nuevos por confirmar.`
        : ''
  return {
    status: 'done',
    message: [message, following].filter(Boolean).join(' ') || 'No hay movimientos nuevos por confirmar.',
    ...(received > 0 ? { href: '#por-confirmar', linkLabel: 'Ir a Por confirmar' } : {}),
  }
}
