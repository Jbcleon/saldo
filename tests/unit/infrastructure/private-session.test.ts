import { describe, expect, it, vi } from 'vitest'
import { EntryIdSchema } from '@/contracts'
import { openPrivateSession } from '@/infrastructure/supabase/session'

describe('control de acceso antes del transporte financiero', () => {
  it('conserva la redirección de sesión para lecturas y escrituras', async () => {
    const navigation = new Error('session navigation')
    const connect = vi.fn(async () => {
      throw navigation
    })
    const session = openPrivateSession(connect)
    await expect(session.reader.overview()).rejects.toBe(navigation)
    await expect(session.reader.accounts()).rejects.toBe(navigation)
    await expect(
      session.ledger.reverse({
        idempotency: { source: 'manual', connectionId: null, reference: 'synthetic-recovery' },
        entryId: EntryIdSchema.parse('00000000-0000-4000-8000-000000000002'),
        reversedOn: '2026-12-18',
        reason: 'Corrección sintética',
      }),
    ).rejects.toBe(navigation)
    expect(connect).toHaveBeenCalledTimes(3)
  })
})
