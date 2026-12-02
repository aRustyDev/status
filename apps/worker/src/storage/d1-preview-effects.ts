import { enqueueSubscriberDeliveries } from '../subscriber-delivery'

type PreviewScope = string | null | undefined
type Guard = { table: 'incidents' | 'maintenance'; id: string; token: string }

function checkedScope(scope: PreviewScope): string | null {
  if (scope == null) return null
  if (!/^[0-9a-f]{64}$/.test(scope)) throw new Error('Invalid preview subscriber scope')
  return scope
}

/** Audit writes share the publication's transaction and mutation guard. */
export function publicationAudit(db: D1Database, scope: PreviewScope, actorEmail: string, action: string,
  entityType: 'incident' | 'maintenance', entityId: string, details: Record<string, unknown>, guard?: Guard): D1PreparedStatement {
  const previewScope = checkedScope(scope)
  const table = previewScope ? 'preview_audit_events' : 'audit_events'
  const columns = `id,actor_email,action,entity_type,entity_id,created_at,details${previewScope ? ',preview_scope' : ''}`
  const values = [crypto.randomUUID(), actorEmail, action, entityType, entityId, Date.now(), JSON.stringify(details), ...(previewScope ? [previewScope] : [])]
  const placeholders = values.map(() => '?').join(',')
  const sql = guard
    ? `INSERT INTO ${table} (${columns}) SELECT ${placeholders} WHERE EXISTS (SELECT 1 FROM ${guard.table} WHERE id=? AND mutation_key=?)`
    : `INSERT INTO ${table} (${columns}) VALUES (${placeholders})`
  return db.prepare(sql).bind(...values, ...(guard ? [guard.id, guard.token] : []))
}

/** Keep outbox creation in the same D1 batch as the publication and receipt. */
export function publicationNotification(db: D1Database, scope: PreviewScope, eventId: string, eventType: string,
  componentIds: string[], now: number, guard?: { id: string; token: string }): D1PreparedStatement {
  const previewScope = checkedScope(scope)
  return enqueueSubscriberDeliveries(db, eventId, eventType, componentIds, now,
    guard ? { table: 'incidents', id: guard.id, mutationKey: guard.token } : undefined,
    previewScope ? { PREVIEW_SUBSCRIBER_SCOPE: previewScope, PREVIEW_SUBSCRIBER_REQUIRED: 'true' } : undefined)
}
