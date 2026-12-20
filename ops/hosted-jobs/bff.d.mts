export type JobContext = { deadline: number; signal: AbortSignal; send: typeof fetch }
export interface HostedJob<T> {
  claim(context: JobContext): Promise<T | null>
  runChunk(context: JobContext & { claim: T }): Promise<{ state: 'completed' | 'deferred' }>
  fail(claim: T, context: JobContext): Promise<void>
  close(context: JobContext): Promise<void>
}
export function handleJob<T>(
  request: Request,
  options: {
    enabled: string | undefined
    secret: string | undefined
    budget?: number
    jobFactory: (context: JobContext) => Promise<HostedJob<T>> | HostedJob<T>
  },
): Promise<Response>
