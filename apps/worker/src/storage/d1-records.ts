import { createIncident, updateIncident } from './d1-incidents'
import { createMaintenance, updateMaintenance } from './d1-maintenance'
import type { AuditEntry, AuditQuery, CheckHistory, ComponentCheck, ComponentStatusRow, EntityAlias, IncidentRecord, MaintenanceRecord, RecordStorage } from './contract'

type IncidentRow = { id: string; title: string; status: string; impact: string; draft: number; created_at: number; updated_at: number; resolved_at: number | null; version: number }
type MaintenanceRow = { id: string; name: string; description: string; starts_at: number; ends_at: number; cancelled: number; version: number }

function stmt(db: D1Database, sql: string, ...values: unknown[]): D1PreparedStatement {
  return db.prepare(sql).bind(...values)
}

async function listIncidents(db: D1Database, admin: boolean): Promise<IncidentRecord[]> {
  const visibility = admin ? '' : 'AND draft=0'
  const selected = `SELECT * FROM incidents WHERE 1=1 ${visibility} AND (
    status <> 'resolved' OR id IN (
      SELECT id FROM incidents WHERE status='resolved' ${visibility} ORDER BY created_at DESC, id DESC LIMIT 200
    )
  )`
  const [records, related, updates] = await Promise.all([
    db.prepare(`WITH selected AS (${selected}) SELECT * FROM selected ORDER BY created_at DESC, id DESC`).all<IncidentRow>(),
    db.prepare(`WITH selected AS (${selected}) SELECT ic.incident_id, ic.component_id, c.name AS component_name FROM incident_components ic JOIN selected i ON i.id=ic.incident_id JOIN components c ON c.id=ic.component_id`).all<{incident_id:string;component_id:string;component_name:string}>(),
    db.prepare(`WITH selected AS (${selected}) SELECT u.incident_id, u.id, u.body, u.status, u.posted_at AS postedAt FROM incident_updates u JOIN selected i ON i.id=u.incident_id ORDER BY u.posted_at, u.rowid`).all<{incident_id:string;id:string;body:string;status:string;postedAt:number}>(),
  ])
  return records.results.map(row => ({ id:row.id,title:row.title,status:row.status,impact:row.impact,draft:Boolean(row.draft),createdAt:row.created_at,updatedAt:row.updated_at,resolvedAt:row.resolved_at,version:row.version,componentIds:related.results.filter(r=>r.incident_id===row.id).map(r=>r.component_id),componentNames:Object.fromEntries(related.results.filter(r=>r.incident_id===row.id).map(r=>[r.component_id,r.component_name])),updates:updates.results.filter(r=>r.incident_id===row.id) }))
}
async function listMaintenance(db: D1Database, admin: boolean, now: number): Promise<MaintenanceRecord[]> {
  const visibility = admin ? '' : 'AND cancelled=0'
  const selected = `SELECT * FROM maintenance WHERE 1=1 ${visibility} AND (
    (cancelled=0 AND ends_at>?) OR id IN (
      SELECT id FROM maintenance WHERE (cancelled=1 OR ends_at<=?) ${visibility}
      ORDER BY starts_at DESC, id DESC LIMIT 200
    )
  )`
  const [rows, related] = await Promise.all([
    stmt(db, `WITH selected AS (${selected}) SELECT * FROM selected ORDER BY starts_at DESC, id DESC`, now, now).all<MaintenanceRow>(),
    stmt(db, `WITH selected AS (${selected}) SELECT mc.maintenance_id, mc.component_id, c.name AS component_name FROM maintenance_components mc JOIN selected m ON m.id=mc.maintenance_id JOIN components c ON c.id=mc.component_id`, now, now).all<{maintenance_id:string;component_id:string;component_name:string}>(),
  ])
  return rows.results.map(row => ({ id:row.id,name:row.name,description:row.description,startsAt:row.starts_at,endsAt:row.ends_at,componentIds:related.results.filter(r=>r.maintenance_id===row.id).map(r=>r.component_id),componentNames:Object.fromEntries(related.results.filter(r=>r.maintenance_id===row.id).map(r=>[r.component_id,r.component_name])),state:row.cancelled ? 'cancelled' : Number(row.starts_at)>now ? 'upcoming' : Number(row.ends_at)>now ? 'active' : 'past',version:row.version }))
}
function auditSource(scope: string | null | undefined): { sql: string; values: string[] } {
  if (scope == null) return {sql:'(SELECT id,actor_email,action,entity_type,entity_id,created_at,details,rowid AS sort_rowid,0 AS source_order,NULL AS previewScope FROM audit_events)',values:[]}
  if (!/^[0-9a-f]{64}$/.test(scope)) throw new Error('Invalid preview subscriber scope')
  return {sql:`(SELECT id,actor_email,action,entity_type,entity_id,created_at,details,rowid AS sort_rowid,0 AS source_order,NULL AS previewScope FROM audit_events a
    WHERE NOT EXISTS (SELECT 1 FROM preview_audit_events own WHERE own.preview_scope=? AND own.id=a.id)
    UNION ALL SELECT id,actor_email,action,entity_type,entity_id,created_at,details,rowid AS sort_rowid,1 AS source_order,preview_scope AS previewScope FROM preview_audit_events WHERE preview_scope=?)`,values:[scope,scope]}
}
async function auditPage(db: D1Database, query: AuditQuery, previewScope?: string | null) {
  const clauses = ['created_at>=?', 'created_at<=?']
  const values: unknown[] = [query.from, query.to]
  if (query.userEmail) {
    clauses.push(`actor_email LIKE ? ESCAPE '\\'`); values.push(`%${query.userEmail.replace(/[\\%_]/g, '\\$&')}%`)
  }
  if (query.entityType) { clauses.push('entity_type=?'); values.push(query.entityType) }
  if (query.action) { clauses.push('action=?'); values.push(query.action) }
  const where = clauses.join(' AND ')
  const source = auditSource(previewScope)
  const count = await stmt(db, `SELECT COUNT(*) AS count FROM ${source.sql} WHERE ${where}`, ...source.values, ...values).first<{ count: number }>()
  const rows = await stmt(db, `SELECT id, actor_email AS userEmail, action, entity_type AS entityType, entity_id AS entityId, created_at AS timestamp, details, previewScope FROM ${source.sql} WHERE ${where} ORDER BY created_at DESC, source_order ASC, sort_rowid DESC LIMIT ? OFFSET ?`, ...source.values, ...values, query.limit, (query.page - 1) * query.limit).all<AuditEntry>()
  return { entries: rows.results, total: count?.count ?? 0 }
}

export function d1RecordStorage(db: D1Database): RecordStorage {
  return {
    incidents: includeDrafts => listIncidents(db, includeDrafts),
    maintenance: (includeCancelled, now) => listMaintenance(db, includeCancelled, now),
    auditPage: (query, previewScope) => auditPage(db, query, previewScope),
    async recentAudit(previewScope) {
      const source = auditSource(previewScope)
      return (await stmt(db, `SELECT id, actor_email AS userEmail, action, entity_type AS entityType, entity_id AS entityId, created_at AS timestamp, details, previewScope FROM ${source.sql} ORDER BY created_at DESC, source_order ASC, sort_rowid DESC LIMIT 200`, ...source.values).all<AuditEntry>()).results
    },
    getIncident(id) {
      return db.prepare('SELECT title,impact,status,draft,resolved_at AS resolvedAt FROM incidents WHERE id=?').bind(id)
        .first<{ title: string; impact: string; status: string; draft: number; resolvedAt: number | null }>()
    },
    getMaintenance(id) {
      return db.prepare('SELECT name,description,starts_at AS startsAt,ends_at AS endsAt,cancelled FROM maintenance WHERE id=?').bind(id)
        .first<{ name: string; description: string; startsAt: number; endsAt: number; cancelled: number }>()
    },
    createMaintenance: input => createMaintenance(db, input),
    updateMaintenance: input => updateMaintenance(db, input),
    async componentsExist(ids) {
      if (!ids.length) return true
      const count = await db.prepare(`SELECT COUNT(*) AS count FROM components WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).first<{ count: number }>()
      return count?.count === ids.length
    },
    createIncident: input => createIncident(db, input),
    updateIncident: input => updateIncident(db, input),
    async alias(entityType, entityId) {
      const result = await db.prepare('SELECT alias FROM entity_aliases WHERE entity_type=? AND entity_id=?').bind(entityType, entityId).first<{ alias: number }>()
      return result?.alias ?? null
    },
    async aliases() {
      return (await db.prepare('SELECT alias, entity_type, entity_id FROM entity_aliases').all<EntityAlias>()).results
    },
    async componentAliases(aliases) {
      if (!aliases.length) return []
      return (await db.prepare(`SELECT alias,entity_id FROM entity_aliases WHERE entity_type='component' AND alias IN (${aliases.map(() => '?').join(',')})`)
        .bind(...aliases).all<{ alias: number; entity_id: string }>()).results
    },
    async components() {
      return (await db.prepare(`SELECT c.*, h.endpoint_id, h.enabled AS check_enabled, h.last_status, h.last_effective_status, h.last_effective_scheduled_at, h.last_scheduled_at, h.last_result_at,
        h.interval_minutes, h.dependency_affected, h.dependency_causes, h.dependency_scheduled_at, r.fingerprint AS registered_fingerprint, g.source_id, g.kind AS source_kind,
        g.source_key, g.source_name, g.source_group, g.stale_after_seconds, g.advisory
        FROM components c LEFT JOIN http_checks h ON h.component_id=c.id
        LEFT JOIN endpoint_registry r ON r.endpoint_id=h.endpoint_id
        LEFT JOIN gatus_sources g ON g.component_id=c.id
        WHERE g.component_id IS NULL OR g.active=1 ORDER BY position, name`).all<ComponentStatusRow>()).results
    },
    async componentCheck(componentId) {
      return db.prepare(`SELECT c.endpoint_id, c.enabled, r.fingerprint FROM http_checks c
        LEFT JOIN endpoint_registry r ON r.endpoint_id = c.endpoint_id WHERE c.component_id = ?`).bind(componentId).first<ComponentCheck>()
    },
    async checkHistory(componentId, fingerprint, since) {
      return (await db.prepare(`SELECT r.completed_at, COALESCE(r.effective_status, r.status) AS status, r.http_status, r.latency_ms FROM http_check_results r
        JOIN http_checks c ON c.id = r.check_id AND c.config_version = r.config_version
        JOIN endpoint_registry registry ON registry.endpoint_id = c.endpoint_id
        WHERE c.component_id = ? AND c.enabled = 1 AND registry.fingerprint = ? AND r.completed_at >= ? ORDER BY r.completed_at`)
        .bind(componentId, fingerprint, since).all<CheckHistory>()).results
    },
  }
}
