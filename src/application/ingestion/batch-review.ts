import type { ImportBasis, ImportedRecord, ImportProposal, SourceMovement } from '@/contracts'
import type { ConfirmRecord, ReviewedOperation } from './review'

export const BATCH_SIZE = 12

type Purchase = Extract<ReviewedOperation, { type: 'expense' | 'income' }> & { type: 'expense' }

export type ReadyPurchase = ConfirmRecord & {
  operation: Purchase
}

function anotherUnassignedCharge(record: ImportedRecord, movement: SourceMovement, pending: ImportedRecord[]) {
  return pending.some((other) => {
    if (
      other.id === record.id ||
      other.accountId !== null ||
      other.content.type !== 'movement' ||
      other.institutionId !== record.institutionId ||
      (other.account.ref !== null && other.account.ref !== record.account.ref)
    ) {
      return false
    }
    const candidate = other.content.movement
    return (
      candidate.direction === 'out' &&
      candidate.amount.unit === movement.amount.unit &&
      candidate.amount.minor === movement.amount.minor &&
      (candidate.occurredOn === movement.occurredOn || candidate.postedOn === movement.postedOn)
    )
  })
}

/** El lote solo propone compras directas sin conflictos. El confirmador sigue siendo la autoridad al registrar. */
export function readyPurchases(basis: ImportBasis, proposals: readonly ImportProposal[]): ReadyPurchase[] {
  // Si parte de la cola no se leyó, no sabemos si allí está el duplicado.
  if (basis.pendingCount !== basis.pending.length) return []

  const byRecord = new Map(proposals.map((proposal) => [proposal.recordId, proposal]))
  const accounts = new Map(basis.accounts.map((account) => [account.accountId, account]))
  const cuts = new Map(basis.balanceCuts?.map(({ accountId, through }) => [accountId, through]))
  const eligible = []
  for (const record of basis.pending) {
    const proposal = byRecord.get(record.id)
    if (
      record.state !== 'pending' ||
      record.reviewId !== null ||
      record.accountId === null ||
      record.account.ref === null ||
      record.content.type !== 'movement' ||
      proposal?.operation !== 'expense' ||
      proposal.blockers.length ||
      proposal.matches.length ||
      proposal.duplicates.length ||
      proposal.counterparts.length ||
      proposal.obligations.length
    ) {
      continue
    }

    const { accountId } = record
    const { movement } = record.content
    const account = accounts.get(accountId)
    const through = cuts.get(accountId) ?? account?.openedOn
    if (
      account?.status !== 'open' ||
      !record.account.products.includes(account.productKind) ||
      account.unit !== 'CLP' ||
      movement.amount.unit !== account.unit ||
      movement.nature !== 'purchase' ||
      movement.direction !== 'out' ||
      movement.installment !== null ||
      movement.original !== null ||
      movement.postedOn > basis.today ||
      (through && (movement.occurredOn <= through || movement.postedOn <= through)) ||
      !basis.links.some(
        (link) =>
          link.institutionId === record.institutionId &&
          link.ref === record.account.ref &&
          link.unit === account.unit &&
          link.accountId === accountId,
      ) ||
      anotherUnassignedCharge(record, movement, basis.pending)
    ) {
      continue
    }

    const { occurredOn, postedOn, description, amount } = movement
    const operation: Purchase = { type: 'expense', accountId, occurredOn, postedOn, description, amount, fxQuotes: [] }
    const splits = proposal.category ? [{ categoryId: proposal.category.categoryId, amount }] : []
    eligible.push({
      recordId: record.id,
      operation,
      splits,
      installments: null,
      obligation: null,
      also: [],
    })
  }
  return eligible
}
