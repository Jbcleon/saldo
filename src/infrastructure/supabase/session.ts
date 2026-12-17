import { readOverview, readTrend } from '@/application/overview'
import type { SaldoSession } from '@/application/ports'
import { createLedger, type RpcClient } from '../db/ledger'

/** La composición valida Auth antes de entregar el cliente. No recibe un propietario del navegador. */
export function openPrivateSession(connect: () => Promise<RpcClient>): SaldoSession {
  const ledger = createLedger({ rpc: async (name, args) => (await connect()).rpc(name, args) })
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
