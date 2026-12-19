import { describe, expect, it } from 'vitest'
import { type HistoryJob, type HistoryProgress, runHistory } from '@/application/ingestion/history'

describe('histórico paginado y recuperable', () => {
  it('retoma la última página persistida sin avanzar durante una interrupción', async () => {
    let progress: HistoryProgress = { next: null, completed: false, pages: 0, found: 0 },
      fail = true
    const job: HistoryJob<string> = {
      exclusive: (run) => run(),
      progress: async () => progress,
      read: async (next) => {
        if (next === 'page-2' && fail) throw new Error('interrupted')
        return { items: ['synthetic'], next: next === null ? 'page-2' : null }
      },
      persist: async (page, expected) => {
        expect(expected).toEqual(progress)
        progress = {
          next: page.next,
          completed: page.next === null,
          pages: progress.pages + 1,
          found: progress.found + page.items.length,
        }
        return progress
      },
    }
    expect((await runHistory(job)).ok).toBe(false)
    expect(progress.pages).toBe(1)
    expect(progress.next).toBe('page-2')
    fail = false
    expect((await runHistory(job)).ok).toBe(true)
    expect(progress).toEqual({ next: null, completed: true, pages: 2, found: 2 })
  })
  it('limita el turno y evita un cursor que no avanza', async () => {
    const progress = { next: 'stuck', completed: false, pages: 1, found: 1 }
    let persisted = false
    const result = await runHistory({
      exclusive: (run) => run(),
      progress: async () => progress,
      read: async () => ({ items: [], next: 'stuck' }),
      persist: async () => {
        persisted = true
        return progress
      },
    })
    expect(result.ok).toBe(false)
    expect(persisted).toBe(false)
  })
})
