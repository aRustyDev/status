import { ReceiptError } from '../idempotency'
import type { MonitorConfiguration, MonitorMutation, MonitorStorage, StoredCheck } from './contract'
import { commitD1Mutation } from './d1-mutation'
import { saveMonitorEditor } from './d1-monitor-editor'

function auditDetails(input: MonitorMutation) {
  const details: Record<string, unknown> = { enabled: input.enabled, intervalMinutes: input.intervalMinutes, expectedStatus: input.expectedStatus }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.componentId)) details.componentId = input.componentId
  return JSON.stringify(details)
}

function audit(db: D1Database, input: { id: string; actorEmail: string }, action: string, details: string, token?: string): D1PreparedStatement {
  const values = [crypto.randomUUID(), input.actorEmail, action, 'check', input.id, Date.now(), details]
  return token
    ? db.prepare(`INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
        SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM http_checks WHERE id=? AND mutation_key=?)`).bind(...values, input.id, token)
    : db.prepare('INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details) VALUES (?,?,?,?,?,?,?)').bind(...values)
}

export function d1MonitorStorage(db: D1Database): MonitorStorage {
  return {
    async list() {
      return (await db.prepare('SELECT id, component_id AS componentId, endpoint_id AS endpointId, enabled, interval_minutes AS intervalMinutes, expected_status AS expectedStatus, config_version AS version, advanced_config AS advancedConfig FROM http_checks')
        .all<{ id: string; componentId: string; endpointId: string; enabled: number; intervalMinutes: number; expectedStatus: number; version: number; advancedConfig: string | null }>()).results
    },
    configuration(id) {
      return db.prepare(`SELECT c.endpoint_id AS endpointId, c.expected_status AS expectedStatus, c.config_version AS version,
        c.advanced_config AS advancedConfig, g.component_id AS gatusComponent FROM http_checks c
        LEFT JOIN gatus_sources g ON g.component_id=c.component_id WHERE c.id=?`).bind(id).first<MonitorConfiguration>()
    },
    async isGatusComponent(id) {
      return !!await db.prepare('SELECT component_id FROM gatus_sources WHERE component_id=?').bind(id).first()
    },
    async isGatusCheck(id) {
      return !!await db.prepare('SELECT c.id FROM http_checks c JOIN gatus_sources g ON g.component_id=c.component_id WHERE c.id=?').bind(id).first()
    },
    async create(input) {
      const statements = [
        db.prepare('INSERT INTO http_checks (id,component_id,endpoint_id,enabled,interval_minutes,expected_status,config_version) VALUES (?,?,?,?,?,?,1)')
          .bind(input.id, input.componentId, input.endpointId, input.enabled ? 1 : 0, input.intervalMinutes, input.expectedStatus),
        audit(db, input, 'create', auditDetails(input)),
      ]
      return commitD1Mutation(db, { statements, receipt: input.receipt, resultId: input.id, resultVersion: 1, status: 201, guardSql: 'SELECT 1 FROM http_checks WHERE id=?', guardValues: [input.id] })
    },
    async update(input) {
      const token = crypto.randomUUID()
      const mutation = db.prepare(`UPDATE http_checks SET component_id=?,endpoint_id=?,enabled=?,interval_minutes=?,expected_status=?,config_version=config_version+1,last_scheduled_at=NULL,last_result_at=NULL,last_status=NULL,mutation_key=?
        WHERE id=? AND config_version=? AND (component_id=? OR (NOT EXISTS (SELECT 1 FROM worker_action_checks WHERE check_id=http_checks.id) AND NOT EXISTS (SELECT 1 FROM monitor_action_links WHERE component_id=http_checks.component_id)))`)
        .bind(input.componentId, input.endpointId, input.enabled ? 1 : 0, input.intervalMinutes, input.expectedStatus, token, input.id, input.version, input.componentId)
      try {
        return await commitD1Mutation(db, { statements: [mutation, audit(db, input, 'update', auditDetails(input), token)], receipt: input.receipt, resultId: input.id,
          resultVersion: input.version + 1, status: 200, guardSql: 'SELECT 1 FROM http_checks WHERE id=? AND mutation_key=?', guardValues: [input.id, token], requireFirstChange: true })
      } catch (error) {
        if (error instanceof ReceiptError && error.status === 409 && error.message === 'This record changed. Reload and try again.') {
          const linked = await db.prepare(`SELECT 1 AS present FROM http_checks h WHERE h.id=? AND h.config_version=? AND h.component_id<>? AND
            (EXISTS (SELECT 1 FROM worker_action_checks WHERE check_id=h.id) OR EXISTS (SELECT 1 FROM monitor_action_links WHERE component_id=h.component_id))`)
            .bind(input.id, input.version, input.componentId).first()
          if (linked) throw new ReceiptError(409, 'Unlink actions before moving this check to another monitor.')
        }
        throw error
      }
    },
    checkForComponent(componentId) {
      return db.prepare('SELECT id,endpoint_id,enabled,interval_minutes,expected_status,config_version,advanced_config FROM http_checks WHERE component_id=?').bind(componentId)
        .first<StoredCheck>()
    },
    saveEditor: input => saveMonitorEditor(db, input),
    async updateAdvanced(input) {
      if (input.unchanged) return commitD1Mutation(db, { statements: [], receipt: input.receipt, resultId: input.id, resultVersion: input.version,
        status: 200, guardSql: 'SELECT 1 FROM http_checks WHERE id=? AND config_version=?', guardValues: [input.id, input.version] })
      const token = crypto.randomUUID()
      const mutation = db.prepare('UPDATE http_checks SET advanced_config=?, mutation_key=? WHERE id=? AND config_version=?').bind(input.advancedConfig, token, input.id, input.version)
      return commitD1Mutation(db, { statements: [mutation, audit(db, input, 'update', JSON.stringify({ version: input.version + 1 }), token)], receipt: input.receipt,
        resultId: input.id, resultVersion: input.version + 1, status: 200, guardSql: 'SELECT 1 FROM http_checks WHERE id=? AND mutation_key=?', guardValues: [input.id, token], requireFirstChange: true })
    },
  }
}
