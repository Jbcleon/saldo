import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { readActivity } from '@/app/movimientos/read-activity'
import type { MovementQuery } from '@/contracts'
import { createCategory, createDatabase, openAccount, type TestDatabase, unwrap, user } from './harness'

let db: TestDatabase
beforeAll(async () => {
  db = await createDatabase()
})
afterAll(() => db?.drop())

it('intercala la cartola en Movimientos, preserva saldos y aísla el historial por propietario', async () => {
  const subject = randomUUID()
  const owner = await db.provision(subject)
  const reader = db.ledger(user(subject))
  const checking = await openAccount(reader, 'checking', 'CLP')
  const demand = await openAccount(reader, 'demand', 'CLP')
  const card = await openAccount(reader, 'credit_card', 'CLP')
  const before = unwrap(await reader.accounts())
  const insert = (
    account: string,
    counter: string | null,
    key: string,
    minor: string,
    treatment: string,
    position: number,
  ) =>
    db.admin.query(
      `insert into public.statement_history (owner_id, account_id, counter_account_id, source_key, bank_date,
        amount, treatment, source_position, description)
        values ($1, $2, $3, $4, '2026-01-10', $5, $6, $7, 'Movimiento de prueba')`,
      [owner, account, counter, key, minor, treatment, position],
    )
  await insert(checking, null, 'prueba-gasto', '-17', 'expense', 1)
  await insert(checking, demand, 'prueba-traspaso', '-30', 'own_transfer', 2)
  await insert(demand, checking, 'prueba-traspaso', '30', 'own_transfer', 2)
  await insert(demand, null, 'prueba-abono', '40', 'income', 3)
  await expect(insert(card, null, 'prueba-tarjeta', '-25', 'expense', 1)).rejects.toThrow('invalid_input')

  const query: MovementQuery = {
    cursor: null,
    from: null,
    to: null,
    status: null,
    accountId: null,
    search: null,
    limit: 2,
  }
  const first = unwrap(await readActivity(query, 'all', reader))
  expect(first.items.map((row) => row.amount.minor)).toEqual(['40', expect.stringMatching(/^-?30$/)])
  const second = unwrap(await readActivity({ ...query, cursor: first.nextCursor }, 'all', reader))
  expect(second.items.map((row) => row.amount.minor)).toEqual([expect.stringMatching(/^-?30$/), '-17'])
  expect(new Set([...first.items, ...second.items].map((row) => row.id)).size).toBe(4)
  expect(second.nextCursor).toBeNull()

  const period = { from: '2026-01-01', to: '2026-01-31' } as const
  expect(unwrap(await reader.statementTotals(period))).toEqual({ income: '40', expense: '17' })
  expect(unwrap(await reader.accounts())).toEqual(before)

  const foreignSubject = randomUUID()
  await db.provision(foreignSubject)
  const foreign = db.ledger(user(foreignSubject))
  expect(unwrap(await foreign.statementHistory(query)).items).toEqual([])
  expect(unwrap(await foreign.statementTotals(period))).toEqual({ income: '0', expense: '0' })

  const expense = second.items.find((row) => row.amount.minor === '-17')
  if (!expense) throw new Error('Falta el gasto sintético')
  const categoryId = await createCategory(reader, 'Categoría sintética de cartola')
  const alternative = await createCategory(reader, 'Otra categoría de prueba')
  const classification = { statementId: expense.id, categoryId, version: 0 }
  expect(unwrap(await reader.statementExpensesByCategory(period))).toEqual([{ categoryId: null, minor: '17' }])
  expect(await foreign.classifyStatementExpense(classification)).toMatchObject({
    ok: false,
    error: { code: 'not_found' },
  })
  expect(unwrap(await reader.classifyStatementExpense(classification))).toEqual({})
  expect(unwrap(await reader.classifyStatementExpense(classification))).toEqual({})
  expect(await reader.classifyStatementExpense({ ...classification, categoryId: alternative })).toMatchObject({
    ok: false,
    error: { code: 'idempotency_conflict' },
  })
  expect(unwrap(await reader.statementExpense(expense.id))).toMatchObject({ categoryId, version: 1 })
  expect(unwrap(await reader.statementExpensesByCategory(period))).toEqual([{ categoryId, minor: '17' }])
  expect(unwrap(await reader.statementTotals(period))).toEqual({ income: '40', expense: '17' })
  expect(unwrap(await reader.accounts())).toEqual(before)
})
