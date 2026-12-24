import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { receiveDetections, receiveRecentOutlook } from '@/application/ingestion/detections'
import { AccountIdSchema, CalendarDateSchema, money, ReceiveImportRequestSchema } from '@/contracts'
import { exportData, restoreData } from '@/infrastructure/db/backup'
import { createDetectionStore } from '@/infrastructure/db/detections'
import { asSession, createDatabase, schemaVersion, type TestDatabase, unwrap, user } from './harness'

let db: TestDatabase, owner: string, otherOwner: string
const subject = randomUUID(),
  other = randomUUID(),
  id = randomUUID()
const key = 'a'.repeat(64)
const request = ReceiveImportRequestSchema.parse({
  connection: { channel: 'email', provider: 'outlook' },
  institutionId: 'banco-ejemplo',
  sourceId: 'banco-ejemplo.avisos',
  adapterVersion: 1,
  document: { key, name: 'Aviso sintético', issuedOn: '2026-01-15' },
  sections: [
    {
      account: { ref: '1234', unit: 'CLP', products: ['checking'] },
      accountId: null,
      records: [
        {
          key: 'synthetic-source-movement',
          content: {
            type: 'movement',
            movement: {
              externalId: null,
              occurredOn: '2026-01-15',
              postedOn: '2026-01-15',
              direction: 'out',
              amount: money('CLP', 1000n),
              original: null,
              description: 'Comercio sintético',
              nature: 'purchase',
              installment: null,
              locator: 'Aviso sintético',
            },
          },
        },
      ],
    },
  ],
  notices: [],
})
const store = (sub = subject) => createDetectionStore(db.rpc(user(sub)))
beforeAll(async () => {
  db = await createDatabase()
  owner = await db.provision(subject)
  otherOwner = await db.provision(other)
  await db.admin.query(
    `insert into public.detected_imports(id,owner_id,provider,source_key,reader_version,reference,name,received_at,kind,request)
 values($1,$2,'outlook',$3,$3,'synthetic-provider-id','Aviso sintético','2026-01-15','ready',$4::jsonb)`,
    [id, owner, key, JSON.stringify(request)],
  )
  await db.admin.query(
    `insert into public.detected_imports(owner_id,provider,source_key,reader_version,reference,name,received_at,kind)
 values($1,'outlook',$2,$2,'synthetic-other-id','Aviso ajeno','2026-01-15','unrecognized')`,
    [otherOwner, 'b'.repeat(64)],
  )
})
afterAll(() => db?.drop())
it('detecta sin contabilizar y conserva RLS incluso si el cliente intenta fijar un owner técnico', async () => {
  const result = unwrap(await store().read({ after: null, kind: 'all' }))
  expect(result.records.map((r) => r.id)).toEqual([id])
  expect(result.counts.ready).toBe(1)
  expect((await db.admin.query('select count(*)::int n from public.journal_entries')).rows[0].n).toBe(0)
  const rows = await asSession(db.api, user(subject), async () => {
    await db.api.query("select set_config('saldo.mail_owner',$1,true)", [otherOwner])
    return (await db.api.query('select id from public.detected_imports')).rows
  })
  expect(rows.map((r) => r.id)).toEqual([id])
  expect(unwrap(await store(other).read({ after: null, kind: 'all' })).counts.ready).toBe(0)
})
it('no permite recibir una detección con un lote de otro propietario ni con un UUID inexistente', async () => {
  expect(await store().acknowledge({ detectionId: id, batchId: randomUUID() })).toMatchObject({
    ok: false,
    error: { code: 'not_found' },
  })
  const batch = unwrap(await db.ledger(user(other)).imports.receive(request))
  expect(await store().acknowledge({ detectionId: id, batchId: batch.batchId })).toMatchObject({
    ok: false,
    error: { code: 'not_found' },
  })
  expect(await store(other).acknowledge({ detectionId: id, batchId: batch.batchId })).toMatchObject({
    ok: false,
    error: { code: 'not_found' },
  })
})
it('deja en el historial los avisos cubiertos por el saldo inicial de la cuenta vinculada', async () => {
  const ledger = db.ledger(user(subject))
  const accountId = AccountIdSchema.parse(randomUUID())
  const older = AccountIdSchema.parse(randomUUID())
  const result = unwrap(
    await receiveRecentOutlook(store(), ledger.imports, {
      accounts: [
        {
          accountId: older,
          status: 'open',
          unit: 'CLP',
          productKind: 'checking',
          openedOn: CalendarDateSchema.parse('2026-01-01'),
        },
        {
          accountId,
          status: 'open',
          unit: 'CLP',
          productKind: 'checking',
          openedOn: CalendarDateSchema.parse('2026-01-15'),
        },
      ],
      links: [{ institutionId: request.institutionId, ref: '1234', unit: 'CLP', accountId }],
    }),
  )
  expect(result).toEqual({ received: 0, known: 0, historical: 1, hasMore: false })
  expect(unwrap(await store().read({ after: null, kind: 'ready' })).records.map((row) => row.id)).toEqual([id])
  expect(unwrap(await ledger.imports.basis()).pendingCount).toBe(0)
})
it('reintenta una recepción sin ACK con idempotencia y no crea asientos ni duplicados', async () => {
  const ledger = db.ledger(user(subject))
  const before = unwrap(await ledger.imports.receive(request))
  expect(before.added).toBe(1)
  const result = unwrap(await receiveDetections(store(), ledger.imports))
  expect(result).toEqual({ received: 0, known: 1 })
  expect(unwrap(await ledger.imports.basis()).pendingCount).toBe(1)
  expect(unwrap(await store().read({ after: null, kind: 'ready' })).records).toEqual([])
  expect(await store().acknowledge({ detectionId: id, batchId: before.batchId })).toEqual({
    ok: true,
    value: { outcome: 'replayed' },
  })
  expect((await db.admin.query('select count(*)::int n from public.journal_entries')).rows[0].n).toBe(0)
})
it('exportación y restauración incluyen detecciones y recibos sin almacenar autorización OAuth', async () => {
  const target = await createDatabase()
  try {
    const data = await exportData(db.admin, schemaVersion())
    await restoreData(target.admin, data, schemaVersion())
    expect((await target.admin.query('select count(*)::int n from public.detected_imports')).rows[0].n).toBe(2)
    expect((await target.admin.query('select count(*)::int n from public.detection_receipts')).rows[0].n).toBe(1)
    const exported = await asSession(db.api, user(subject), () =>
      db.api.query("select public.export_space('{}'::jsonb) result"),
    )
    expect(exported.rows[0].result.tables.detected_imports).toHaveLength(1)
    expect(exported.rows[0].result.tables.detection_receipts).toHaveLength(1)
    expect(JSON.stringify(exported.rows[0].result)).not.toContain('refreshToken')
  } finally {
    await target.drop()
  }
})
it('anon, service_role y authenticated no pueden insertar detecciones ni recibos directamente', async () => {
  for (const role of ['anon', 'service_role', 'authenticated']) {
    const result = await db.admin.query(
      "select has_table_privilege($1,'public.detected_imports','INSERT') a,has_table_privilege($1,'public.detection_receipts','INSERT') b",
      [role],
    )
    expect(Object.values(result.rows[0])).toEqual([false, false])
  }
})

it('pagina sin perder detecciones con igual timestamp y rechaza cursores ajenos', async () => {
  const sub = randomUUID(),
    own = await db.provision(sub)
  await db.admin.query(
    `insert into public.detected_imports(owner_id,provider,source_key,reader_version,reference,name,received_at,kind,detected_at)
    select $1,'outlook',lpad(i::text,64,'0'),repeat('a',64),'synthetic-'||i,'Aviso sintético',now(),'unrecognized','2026-01-15' from generate_series(1,23) i`,
    [own],
  )
  const initial = unwrap(await store(sub).read({ after: null, kind: 'all' }))
  expect(initial.records).toHaveLength(20)
  expect(initial.counts.unrecognized).toBe(23)
  expect(initial.next).not.toBeNull()
  const remaining = unwrap(await store(sub).read({ after: initial.next, kind: 'all' }))
  expect(remaining.records).toHaveLength(3)
  expect(remaining.next).toBeNull()
  expect(new Set([...initial.records, ...remaining.records].map((r) => r.id)).size).toBe(23)
  expect(await store(other).read({ after: initial.next, kind: 'all' })).toMatchObject({
    ok: false,
    error: { code: 'not_found' },
  })
  expect(unwrap(await store(sub).read({ after: null, kind: 'ready' })).records).toEqual([])
})
