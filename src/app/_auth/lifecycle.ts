import { notFound } from 'next/navigation'
import { deploymentOf } from '@/infrastructure/deployment'
import { runtimeOf } from '@/infrastructure/runtime'

export function requireAccountLifecycle() {
  const runtime = runtimeOf(process.env)
  if (runtime.mode !== 'private' || !deploymentOf(process.env).accountLifecycle) notFound()
  return runtime
}
