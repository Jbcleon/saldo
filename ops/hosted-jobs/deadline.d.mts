import type { JobContext } from './bff.mjs'
export function requireTime(deadline: number, signal?: AbortSignal, now?: number): number
export function deadlineFetch(context: Omit<JobContext, 'send'> & { send?: typeof fetch }): typeof fetch
