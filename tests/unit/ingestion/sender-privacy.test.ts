import { describe, expect, it } from 'vitest'
import { isPublicSenderCatalog, PUBLIC_BANK_NOTIFICATION_SENDERS } from '@/infrastructure/ingestion/mail/public-senders'

describe('excepción de privacidad de remitentes técnicos', () => {
  it('solo permite direcciones exactas dentro del catálogo revisado', () => {
    for (const sender of PUBLIC_BANK_NOTIFICATION_SENDERS) {
      expect(isPublicSenderCatalog('src/infrastructure/ingestion/mail/public-senders.ts', sender)).toBe(true)
      expect(isPublicSenderCatalog('captura.eml', sender)).toBe(false)
      expect(isPublicSenderCatalog('README.md', sender)).toBe(false)
      expect(isPublicSenderCatalog('src/infrastructure/ingestion/mail/public-senders.ts', `other-${sender}`)).toBe(
        false,
      )
    }
    expect(isPublicSenderCatalog('src/infrastructure/ingestion/mail/public-senders.ts', 'person@example.test')).toBe(
      false,
    )
  })
})
