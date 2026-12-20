import type { z } from 'zod'
import type { DetectionStore } from '@/application/ingestion/detections'
import { DETECTION_RPC, ErrorCodeSchema, fail, ok, type Result } from '@/contracts'
import type { RpcClient } from './ledger'

/** Mismo transporte autenticado que el ledger; sin propietario en la firma ni credenciales técnicas. */
export function createDetectionStore(connect: RpcClient | (() => Promise<RpcClient>)): DetectionStore {
  const call = async <N extends keyof typeof DETECTION_RPC>(
    name: N,
    input: unknown,
  ): Promise<Result<z.output<(typeof DETECTION_RPC)[N]['response']>>> => {
    const request = DETECTION_RPC[name].request.safeParse(input)
    if (!request.success) return fail('invalid_input', 'detection')
    const client = typeof connect === 'function' ? await connect() : connect
    try {
      const result = await client.rpc(name, { request: request.data })
      if (result.error) {
        const code = ErrorCodeSchema.safeParse(result.error.message)
        return fail(code.success ? code.data : 'unavailable', 'detection')
      }
      const data = DETECTION_RPC[name].response.safeParse(result.data)
      return data.success
        ? ok(data.data as z.output<(typeof DETECTION_RPC)[N]['response']>)
        : fail('unavailable', 'detection')
    } catch {
      return fail('unavailable', 'detection')
    }
  }
  return {
    read: (request) => call('read_detections', request),
    acknowledge: (request) => call('acknowledge_detection', request),
  }
}
