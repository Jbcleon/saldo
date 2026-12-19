import { randomUUID } from 'node:crypto'
import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createLedger } from '@/infrastructure/db/ledger'
import { SUPABASE_ACCESS_GUARD } from '@/infrastructure/supabase/migrations'
import { clpSingle, createDatabase, openAccount, post, type TestDatabase, unwrap } from './harness'

let db: TestDatabase
const subject = randomUUID(),
  other = randomUUID(),
  session = randomUUID(),
  otherSession = randomUUID()
type Claims = { sub: string; session_id: string; aal: string }
const claims: Claims = { sub: subject, session_id: session, aal: 'aal2' }
async function rpc(client: Client, claim: Claims, name: string, request: unknown = {}) {
  await client.query('begin')
  try {
    await client.query('set local role authenticated')
    await client.query("select set_config('request.jwt.claims',$1,true)", [
      JSON.stringify({ ...claim, role: 'authenticated' }),
    ])
    const { rows } = await client.query(`select public.${name}($1::jsonb)::text as data`, [JSON.stringify(request)])
    await client.query('commit')
    return JSON.parse(rows[0].data)
  } catch (error) {
    await client.query('rollback')
    throw error
  }
}
async function platform(sql: string, values: unknown[] = []) {
  await db.admin.query('reset session authorization')
  try {
    return await db.admin.query(sql, values)
  } finally {
    await db.admin.query('set session authorization saldo_migrator')
  }
}
beforeAll(async () => {
  db = await createDatabase(undefined, 'supabase')
  await platform(`create table auth.sessions(id uuid primary key,user_id uuid not null,not_after timestamptz);
    create table auth.mfa_factors(id uuid primary key,user_id uuid not null,status text not null);
    create function auth.jwt() returns jsonb language sql stable set search_path='' as
      $$ select nullif(current_setting('request.jwt.claims',true),'')::jsonb $$;`)
  await platform(`${SUPABASE_ACCESS_GUARD}\ngrant select on auth.sessions,auth.mfa_factors to saldo_migrator;`)
  await platform('insert into auth.sessions(id,user_id) values($1,$2),($3,$4)', [session, subject, otherSession, other])
})
afterAll(async () => {
  await db?.drop()
})

describe('espacio vacío y protección de plataforma', () => {
  it('no acepta anónimo ni un session_id ajeno, inexistente o vencido', async () => {
    await expect(rpc(db.api, { ...claims, session_id: otherSession }, 'read_space')).rejects.toThrow('unauthenticated')
    await expect(rpc(db.api, { ...claims, session_id: randomUUID() }, 'read_space')).rejects.toThrow('unauthenticated')
    await platform("update auth.sessions set not_after=now()-interval '1 second' where id=$1", [session])
    await expect(rpc(db.api, claims, 'read_space')).rejects.toThrow('unauthenticated')
    await platform('update auth.sessions set not_after=null where id=$1', [session])
    await db.api.query('begin')
    await db.api.query('set local role anon')
    try {
      await expect(db.api.query("select public.initialize_space('{}')")).rejects.toThrow('permission denied')
    } finally {
      await db.api.query('rollback')
    }
  })
  it('rechaza alta AAL1 incluso sin autenticador, sin dejar datos parciales', async () => {
    await expect(
      rpc(db.api, { ...claims, aal: 'aal1' }, 'initialize_space', { baseUnit: 'CLP', initialCategories: true }),
    ).rejects.toThrow('unauthenticated')
    expect((await db.admin.query('select count(*)::text as n from public.owners')).rows[0].n).toBe('0')
  })
  it('alta concurrente e idempotente, sin productos ni movimientos de demostración', async () => {
    const second = await db.connect()
    const request = { baseUnit: 'CLP', initialCategories: true }
    const [a, b] = await Promise.all([
      rpc(db.api, claims, 'initialize_space', request),
      rpc(second, claims, 'initialize_space', request),
    ])
    expect(a).toEqual(b)
    expect(a).toEqual({ state: 'ready', baseUnit: 'CLP', timezone: 'America/Santiago', mfaRequired: true })
    expect((await db.admin.query('select count(*)::text as n from public.owners')).rows[0].n).toBe('1')
    expect(await rpc(db.api, claims, 'list_accounts')).toEqual([])
    expect(await rpc(db.api, claims, 'list_categories')).toHaveLength(7)
    await expect(rpc(db.api, claims, 'initialize_space', { baseUnit: 'USD', initialCategories: true })).rejects.toThrow(
      'already_opened',
    )
    await expect(rpc(db.api, claims, 'initialize_space', { ...request, ownerId: randomUUID() })).rejects.toThrow(
      'invalid_input',
    )
    expect(await rpc(db.api, { sub: other, session_id: otherSession, aal: 'aal1' }, 'read_space')).toEqual({
      state: 'uninitialized',
    })
  })
  it('exporta solo el espacio actual, sin Auth ni vínculos privados y con números monetarios exactos', async () => {
    await rpc(db.api, { sub: other, session_id: otherSession, aal: 'aal2' }, 'initialize_space', {
      baseUnit: 'USD',
      initialCategories: false,
    })
    const ledger = createLedger({
      rpc: async (name, { request }) => ({ data: await rpc(db.api, claims, name, request), error: null }),
    })
    const bank = await openAccount(ledger, 'checking', 'CLP')
    unwrap(await post(ledger, clpSingle('income', bank, 9007199254740993n)))
    const exported = await rpc(db.api, claims, 'export_space')
    expect(exported.format).toBe('saldo.export.v1')
    expect(exported.tables.owners).toHaveLength(1)
    expect(exported.tables.owners[0].base_unit).toBe('CLP')
    expect(exported.tables.categories).toHaveLength(7)
    expect(exported.tables.journal_entries).toHaveLength(1)
    expect(exported.tables.postings.some((p: { amount: string }) => p.amount === '9007199254740993')).toBe(true)
    expect(exported.tables).not.toHaveProperty('identity_links')
    expect(exported.tables).not.toHaveProperty('sessions')
    expect(JSON.stringify(exported)).not.toContain(other)
  })
  it('MFA se mantiene obligatorio aun sin factores y después de quitar el último', async () => {
    await expect(rpc(db.api, { ...claims, aal: 'aal1' }, 'list_accounts')).rejects.toThrow('unauthenticated')
    const factor = randomUUID()
    await platform("insert into auth.mfa_factors values($1,$2,'verified')", [factor, subject])
    await platform('delete from auth.mfa_factors where id=$1', [factor])
    await expect(rpc(db.api, { ...claims, aal: 'aal1' }, 'read_space')).rejects.toThrow('unauthenticated')
    expect((await rpc(db.api, claims, 'read_space')).state).toBe('ready')
  })
  it('revocar la sesión rechaza su JWT anterior en lectura y escritura sin afectar otra identidad', async () => {
    await platform('delete from auth.sessions where id=$1', [session])
    await expect(rpc(db.api, claims, 'list_accounts')).rejects.toThrow('unauthenticated')
    await expect(rpc(db.api, claims, 'initialize_space', { baseUnit: 'CLP', initialCategories: true })).rejects.toThrow(
      'unauthenticated',
    )
    expect(await rpc(db.api, { sub: other, session_id: otherSession, aal: 'aal2' }, 'read_space')).toMatchObject({
      state: 'ready',
      baseUnit: 'USD',
    })
    await db.api.query('begin')
    await db.api.query('set local role authenticated')
    try {
      await expect(db.api.query('select private.platform_subject()')).rejects.toThrow('permission denied')
    } finally {
      await db.api.query('rollback')
    }
  })
})
