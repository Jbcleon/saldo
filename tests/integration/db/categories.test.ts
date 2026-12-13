import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { type CategoryId, money } from '@/contracts'
import {
  clpSingle,
  createCategory,
  createDatabase,
  manual,
  openAccount,
  post,
  type TestDatabase,
  unwrap,
  user,
} from './harness'

let db: TestDatabase
let ledger: ReturnType<TestDatabase['ledger']>
beforeAll(async () => {
  db = await createDatabase()
})
beforeEach(async () => {
  const subject = randomUUID()
  await db.provision(subject)
  ledger = db.ledger(user(subject))
})
afterAll(() => db.drop())

const code = (value: string) => ({ ok: false, error: { code: value } })
const archive = (categoryId: CategoryId, archived = true) => ledger.categories.archive({ categoryId, archived })

it('dos niveles, con nombres únicos en cada uno aunque estén archivados', async () => {
  const food = await createCategory(ledger, 'Comida')
  const market = await createCategory(ledger, 'Supermercado', food)
  await createCategory(ledger, 'Comida', food)
  const { create } = ledger.categories
  expect(await create({ name: 'COMIDA', parentId: null })).toEqual(code('duplicated_name'))
  expect(await create({ name: 'supermercado', parentId: food })).toEqual(code('duplicated_name'))
  expect(await create({ name: 'Tercer nivel', parentId: market })).toEqual(code('invalid_input'))
  expect(await create({ name: 'Sin padre', parentId: randomUUID() as CategoryId })).toEqual(code('invalid_input'))
  unwrap(await archive(market))
  expect(await create({ name: 'Supermercado', parentId: food })).toEqual(code('duplicated_name'))
  expect(unwrap(await ledger.categories.list())).toHaveLength(3)
})

it('renombrar y archivar se pueden repetir sin efecto, y solo un cambio deja auditoría', async () => {
  const id = await createCategory(ledger, 'Casa')
  await createCategory(ledger, 'Viajes')
  for (let i = 0; i < 2; i++)
    expect(unwrap(await ledger.categories.rename({ categoryId: id, name: 'Hogar' }))).toEqual({
      id,
      parentId: null,
      name: 'Hogar',
      archived: false,
    })
  expect(await ledger.categories.rename({ categoryId: id, name: 'viajes' })).toEqual(code('duplicated_name'))
  for (let i = 0; i < 2; i++) expect(unwrap(await archive(id)).archived).toBe(true)
  expect(unwrap(await archive(id, false)).archived).toBe(false)
  const { rows } = await db.admin.query(
    'select action from public.audit_events where entity_id = $1 order by recorded_at',
    [id],
  )
  expect(rows.map(({ action }) => action)).toEqual([
    'create_category',
    'rename_category',
    'archive_category',
    'archive_category',
  ])
})

it('una raíz no se archiva con subcategorías activas ni una subcategoría revive bajo una raíz archivada', async () => {
  const root = await createCategory(ledger, 'Transporte')
  const child = await createCategory(ledger, 'Bencina', root)
  expect(await archive(root)).toEqual(code('invalid_input'))
  unwrap(await archive(child))
  unwrap(await archive(root))
  expect(await archive(child, false)).toEqual(code('invalid_input'))
  expect(await ledger.categories.create({ name: 'Metro', parentId: root })).toEqual(code('invalid_input'))
  unwrap(await archive(root, false))
  unwrap(await archive(child, false))
})

it('una archivada conserva sus clasificaciones y no admite otras nuevas', async () => {
  const [old, other] = [await createCategory(ledger, 'Antigua'), await createCategory(ledger, 'Otra')]
  const bank = await openAccount(ledger, 'checking', 'CLP')
  const spend = async () => unwrap(await post(ledger, clpSingle('expense', bank, 1_000n))).entryId
  const [classified, fresh] = [await spend(), await spend()]
  const split = (categoryId: CategoryId, minor: bigint) => ({ categoryId, amount: money('CLP', minor) })
  const classify = (entryId: typeof fresh, ...splits: ReturnType<typeof split>[]) =>
    ledger.classify({ idempotency: manual(), entryId, splits })
  unwrap(await classify(classified, split(old, 1_000n)))
  unwrap(await archive(old))
  expect(unwrap(await ledger.entryDetail(classified)).splits).toEqual([split(old, 1_000n)])
  expect(await classify(fresh, split(old, 1_000n))).toEqual(code('invalid_input'))
  expect(unwrap(await ledger.entryDetail(fresh)).splits).toEqual([])
  // Corregir otra división no obliga a quitar la archivada; una vez quitada, no vuelve.
  unwrap(await classify(classified, split(old, 400n), split(other, 600n)))
  unwrap(await classify(classified, split(other, 1_000n)))
  expect(await classify(classified, split(old, 1_000n))).toEqual(code('invalid_input'))
})

it('crear bajo una raíz mientras se archiva nunca deja una subcategoría activa bajo una archivada', async () => {
  const subject = randomUUID()
  await db.provision(subject)
  const ledgers = await Promise.all([1, 2].map(async () => db.ledger(user(subject), await db.connect())))
  for (let i = 0; i < 10; i++) {
    const [first, second] = ledgers as [typeof ledger, typeof ledger]
    const root = await createCategory(first, `Raíz ${i}`)
    const results = await Promise.all([
      first.categories.create({ name: 'Hija', parentId: root }),
      second.categories.archive({ categoryId: root, archived: true }),
    ])
    expect(results.filter(({ ok }) => ok)).toHaveLength(1)
  }
})
