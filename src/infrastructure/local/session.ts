import { DatabaseError, Pool } from 'pg'
import { readOverview, readTrend } from '@/application/overview'
import type { SaldoSession } from '@/application/ports'
import { createLedger, type RpcClient } from '../db/ledger'
import { LOCAL_SUBJECT, requireLoopback } from '../runtime'

/** Los datos del JWT que la Data API pondría en cada solicitud. Aquí son fijos: nada los recibe de afuera. */
const CLAIMS = JSON.stringify({ sub: LOCAL_SUBJECT, role: 'authenticated' })

/**
 * Una transacción por llamada, igual que la Data API: la conexión entra como `saldo_api`, sin privilegios, y solo dentro
 * de ella toma el rol y la identidad. Al terminar no queda ninguna sesión autenticada en el pool.
 */
const rpcOver = (pool: Pool): RpcClient => ({
  async rpc(name, { request }) {
    const client = await pool.connect()
    let broken = false
    try {
      await client.query('begin')
      await client.query('set local role authenticated')
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [CLAIMS])
      const { rows } = await client.query(`select public.${client.escapeIdentifier(name)}($1::jsonb)::text as data`, [
        JSON.stringify(request),
      ])
      await client.query('commit')
      // Como texto: ningún importe pasa por `number`.
      return { data: JSON.parse(rows[0].data), error: null }
    } catch (error) {
      // Una conexión que no puede deshacer su transacción no vuelve al pool.
      await client.query('rollback').catch(() => {
        broken = true
      })
      if (error instanceof DatabaseError) return { data: null, error: { message: error.message, code: error.code } }
      throw error
    } finally {
      client.release(broken)
    }
  },
})

// `next dev` vuelve a evaluar los módulos en cada cambio: sin esto, cada recarga dejaría abiertas sus conexiones.
const shared = globalThis as typeof globalThis & { saldoLocalPools?: Map<string, Pool> }

function poolFor(databaseUrl: string): Pool {
  shared.saldoLocalPools ??= new Map()
  const known = shared.saldoLocalPools.get(databaseUrl)
  if (known !== undefined) return known
  const pool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 3_000 })
  // Si la base se detiene, las conexiones ociosas avisan por aquí; sin un oyente, el proceso terminaría.
  pool.on('error', () => {})
  shared.saldoLocalPools.set(databaseUrl, pool)
  return pool
}

/**
 * Sesión del modo local, siempre del propietario sintético. No conecta al crearse y se puede pedir en cada solicitud: el
 * pool se comparte. Lanza solo si el destino no está en este equipo; con la base detenida, cada llamada responde
 * `unavailable`.
 */
export function openLocalSession(databaseUrl: string): SaldoSession {
  const ledger = createLedger(
    rpcOver(poolFor(requireLoopback('SALDO_DATABASE_URL', databaseUrl, ['postgresql:', 'postgres:']))),
  )
  return {
    reader: { ...ledger, overview: () => readOverview(ledger), trend: (query) => readTrend(query, ledger) },
    ledger,
    reviews: ledger.reviews,
    categories: ledger.categories,
    cards: ledger.cards,
    planning: ledger.planning,
    imports: ledger.imports,
  }
}

/** Cierra las conexiones. Para pruebas y scripts: la aplicación las mantiene mientras vive. */
export async function closeLocalSessions(): Promise<void> {
  const pools = [...(shared.saldoLocalPools?.values() ?? [])]
  shared.saldoLocalPools?.clear()
  await Promise.all(pools.map((pool) => pool.end()))
}
