import { type DocumentFormat, fail, type Result } from '@/contracts'
import type { Reason } from './limits'

export const unreadable = (format: DocumentFormat, reason: Reason) =>
  fail('document_unreadable', `${format}:${reason}`) as Result<never>
