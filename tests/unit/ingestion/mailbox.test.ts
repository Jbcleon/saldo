import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openLocalMailbox } from '@/infrastructure/local/mailbox'

it('lee el buzón ficticio, y sin archivo o con uno dañado no hay buzón', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'saldo-'))
  const path = join(folder, 'correos.json')
  expect(await openLocalMailbox(() => readFile(path, 'utf8'))).toBeNull()
  await writeFile(path, '[{"id":1}]')
  expect(await openLocalMailbox(() => readFile(path, 'utf8'))).toBeNull()
  const mail = { id: 'a', from: 'a@example.com', authenticated: true, subject: 's', text: 't' }
  await writeFile(path, JSON.stringify([{ ...mail, receivedAt: '2026-01-10T12:00:00Z' }]))
  const mailbox = await openLocalMailbox(() => readFile(path, 'utf8'))
  expect(await mailbox?.read({ since: '2026-01-01T00:00:00Z' }, null)).toMatchObject({
    value: { items: [{ key: 'a' }], nextPage: null, cursor: '1' },
  })
})
