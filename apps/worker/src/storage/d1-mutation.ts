import { ReceiptError, type Receipt, type ReceiptClaim } from '../idempotency'
import { findReceipt, receiptClaim, receiptFinish } from './d1-idempotency'

type Mutation = {
  statements: D1PreparedStatement[]
  receipt: ReceiptClaim | null
  resultId: string
  resultVersion: number
  status: number
  guardSql: string
  guardValues: unknown[]
  aliasType?: string
  requireFirstChange?: boolean
}

/** Execute the mutation, audit, and optional receipt in one D1 transaction. */
export async function commitD1Mutation(db: D1Database, input: Mutation): Promise<Receipt | null> {
  if (!input.receipt) {
    if (!input.statements.length) return null
    const results = await db.batch(input.statements)
    if (input.requireFirstChange && !results[0].meta.changes) throw new ReceiptError(409, 'This record changed. Reload and try again.')
    return null
  }
  const token = crypto.randomUUID()
  try {
    await db.batch([
      db.prepare('DELETE FROM mutation_receipts WHERE rowid IN (SELECT rowid FROM mutation_receipts WHERE expires_at<=? LIMIT 100)').bind(Date.now()),
      receiptClaim(db, input.receipt, token),
      ...input.statements,
      receiptFinish(db, input.receipt, token, input.status, input.resultId, input.resultVersion, input.guardSql, input.guardValues, input.aliasType),
    ])
    return null
  } catch (error) {
    const existing = await findReceipt(db, input.receipt)
    if (existing) return existing
    if (error instanceof Error && error.message.includes('NOT NULL constraint failed: mutation_receipts.status')) throw new ReceiptError(409, 'This record changed. Reload and try again.')
    if (error instanceof Error && error.message.includes('Mutation identity changed')) throw new ReceiptError(403, 'Insufficient role')
    throw error
  }
}
