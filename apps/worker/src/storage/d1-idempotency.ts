import { ReceiptError, type Receipt, type ReceiptClaim } from '../idempotency'

export async function findReceipt(db: D1Database, ctx: ReceiptClaim): Promise<Receipt | null> {
  const row = await db.prepare(`SELECT r.request_hash,r.status,r.result_id,r.result_alias,r.result_version,
    u.version AS current_actor_version,u.role AS current_actor_role FROM mutation_receipts r JOIN users u ON u.id=r.actor_id
    WHERE r.actor_id=? AND r.request_key=?`).bind(ctx.actor.id, ctx.storageKey).first<Receipt & {current_actor_version:number;current_actor_role:string}>()
  if (!row) return null
  if (row.current_actor_version !== ctx.actor.version || row.current_actor_role !== ctx.actor.role) throw new ReceiptError(403, 'Identity changed; refresh and try again')
  if (row.request_hash !== ctx.hash) throw new ReceiptError(409, 'Idempotency key was already used for a different request')
  if (row.status < 200) throw new ReceiptError(503, 'Mutation receipt is incomplete')
  return row
}

/** Prefix and suffix run in the same D1 batch as the mutation and its audit. */
export function receiptClaim(db: D1Database, ctx: ReceiptClaim, token: string): D1PreparedStatement {
  return db.prepare(`INSERT INTO mutation_receipts (actor_id,request_key,request_hash,actor_version,attempt_token,status,expires_at)
    VALUES (?,?,?,?,?,0,?)`).bind(ctx.actor.id, ctx.storageKey, ctx.hash, ctx.actor.version, token, ctx.expiresAt)
}

export function receiptFinish(db: D1Database, ctx: ReceiptClaim, token: string, status: number, resultId: string, resultVersion: number,
  guardSql: string, guardValues: unknown[], aliasType?: string): D1PreparedStatement {
  const alias = aliasType ? '(SELECT alias FROM entity_aliases WHERE entity_type=? AND entity_id=?)' : 'NULL'
  return db.prepare(`UPDATE mutation_receipts SET status=CASE WHEN EXISTS (${guardSql}) THEN ? ELSE NULL END,
    result_id=?, result_version=?, result_alias=${alias} WHERE actor_id=? AND request_key=? AND attempt_token=?`)
    .bind(...guardValues, status, resultId, resultVersion, ...(aliasType ? [aliasType, resultId] : []), ctx.actor.id, ctx.storageKey, token)
}
