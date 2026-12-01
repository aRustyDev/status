import { ReceiptError } from '../idempotency'
import { findReceipt } from './d1-idempotency'
import type { EditorMutation } from './contract'
import { commitD1Mutation } from './d1-mutation'

function stmt(db: D1Database, sql: string, ...values: unknown[]): D1PreparedStatement {
  return db.prepare(sql).bind(...values)
}

export async function saveMonitorEditor(db: D1Database, input: EditorMutation) {
  const { componentId, creating, componentVersion, name, manualStatus, position, tags, actor, receipt, channelIds, expectedChannelIds, dependencyIds, current, check } = input
  const token = crypto.randomUUID()
  const checkGuard = check ? current ? ' AND EXISTS (SELECT 1 FROM http_checks WHERE id=? AND config_version=?)' : ' AND NOT EXISTS (SELECT 1 FROM http_checks WHERE component_id=?)' : ''
  const guardValues = check ? current ? [current.id, current.config_version] : [componentId] : []
  const selectedJson = channelIds === undefined ? null : JSON.stringify(channelIds)
  const expectedJson = expectedChannelIds === undefined ? null : JSON.stringify(expectedChannelIds)
  const channelGuard = channelIds === undefined ? '' : ` AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?)
    AND (SELECT COUNT(*) FROM notification_channels WHERE id IN (SELECT value FROM json_each(?)))=?`
  const channelGuardValues = channelIds === undefined ? [] : [actor.id, actor.version, selectedJson, channelIds.length]
  const dependencyGuard = dependencyIds === undefined ? '' : ` AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?)`
  const dependencyGuardValues = dependencyIds === undefined ? [] : [actor.id, actor.version]
  const snapshotGuard = expectedChannelIds === undefined ? '' : ` AND NOT EXISTS (SELECT 1 FROM monitor_notification_channels WHERE component_id=components.id AND channel_id NOT IN (SELECT value FROM json_each(?)))
    AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value NOT IN (SELECT channel_id FROM monitor_notification_channels WHERE component_id=components.id))`
  const snapshotValues = expectedChannelIds === undefined ? [] : [expectedJson, expectedJson]
  const operations: D1PreparedStatement[] = []
  if (creating) operations.push(stmt(db, `INSERT INTO components (id,name,position,manual_status,updated_at,mutation_key,tags) SELECT ?,?,?,?,?,?,? WHERE 1=1${channelGuard}${dependencyGuard}`, componentId, name, position, manualStatus, Date.now(), token, tags, ...channelGuardValues, ...dependencyGuardValues))
  else operations.push(stmt(db, `UPDATE components SET name=?,manual_status=?,position=?,updated_at=?,version=version+1,mutation_key=?,tags=COALESCE(?,tags) WHERE id=? AND version=? AND NOT EXISTS (SELECT 1 FROM gatus_sources WHERE component_id=components.id)${checkGuard}${channelGuard}${dependencyGuard}${snapshotGuard}`, name, manualStatus, position, Date.now(), token, tags, componentId, componentVersion, ...guardValues, ...channelGuardValues, ...dependencyGuardValues, ...snapshotValues))
  if (check && check.changed) {
    if (!current) operations.push(stmt(db, `INSERT INTO http_checks (id,component_id,endpoint_id,enabled,interval_minutes,expected_status,advanced_config) SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM components WHERE id=? AND mutation_key=?)`, check.id, componentId, check.endpointId, check.enabled ? 1 : 0, check.intervalMinutes, check.expectedStatus, check.advancedConfig, componentId, token))
    // The advanced-config trigger increments the revision when that value changes.
    else operations.push(stmt(db, `UPDATE http_checks SET endpoint_id=?,enabled=?,interval_minutes=?,expected_status=?,advanced_config=?,config_version=config_version + CASE WHEN advanced_config IS ? THEN 1 ELSE 0 END,last_scheduled_at=NULL,last_result_at=NULL,last_status=NULL,mutation_key=? WHERE id=? AND config_version=? AND EXISTS (SELECT 1 FROM components WHERE id=? AND mutation_key=?)`, check.endpointId, check.enabled ? 1 : 0, check.intervalMinutes, check.expectedStatus, check.advancedConfig, check.advancedConfig, token, current.id, current.config_version, componentId, token))
    const details: Record<string, unknown> = { intervalMinutes: check.intervalMinutes, expectedStatus: check.expectedStatus }
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(componentId)) details.componentId = componentId
    details.enabled = check.enabled
    operations.push(stmt(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM components WHERE id=? AND mutation_key=?)`, crypto.randomUUID(), actor.email, current ? 'update' : 'create', 'check', check.id, Date.now(), JSON.stringify(details), componentId, token))
  }
  if (channelIds !== undefined) {
    operations.push(stmt(db, `DELETE FROM monitor_notification_channels WHERE component_id=? AND channel_id NOT IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM components WHERE id=? AND mutation_key=?)`, componentId, selectedJson, componentId, token))
    operations.push(stmt(db, `INSERT OR IGNORE INTO monitor_notification_channels (component_id,channel_id) SELECT ?,value FROM json_each(?) WHERE EXISTS (SELECT 1 FROM components WHERE id=? AND mutation_key=?)`, componentId, selectedJson, componentId, token))
  }
  if (dependencyIds !== undefined) {
    operations.push(stmt(db, `DELETE FROM monitor_dependencies WHERE dependent_id=? AND EXISTS (SELECT 1 FROM components WHERE id=? AND mutation_key=?)`, componentId, componentId, token))
    for (const dependencyId of dependencyIds) operations.push(stmt(db, `INSERT INTO monitor_dependencies (dependent_id,depends_on_id) SELECT ?,? WHERE EXISTS (SELECT 1 FROM components WHERE id=? AND mutation_key=?)`, componentId, dependencyId, componentId, token))
  }
  operations.push(stmt(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
    SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM components WHERE id=? AND mutation_key=?)`, crypto.randomUUID(), actor.email, creating ? 'create' : 'update', 'component', componentId, Date.now(), JSON.stringify({ status: manualStatus, position }), componentId, token))
  try {
    const replay = await commitD1Mutation(db, { statements: operations, receipt, resultId: componentId, resultVersion: componentVersion + 1,
      status: creating ? 201 : 200, guardSql: 'SELECT 1 FROM components WHERE id=? AND mutation_key=?', guardValues: [componentId, token], aliasType: 'component' })
    if (replay) return replay
  } catch (error) {
    if (error instanceof Error && (error.message.includes('monitor dependency cycle') || error.message.includes('invalid monitor dependency'))) throw new ReceiptError(400, error.message.includes('cycle') ? 'Dependency cycle' : 'Invalid dependency')
    throw error
  }
  const saved = await findReceipt(db, receipt)
  if (!saved) throw new Error('Missing mutation receipt')
  return saved
}
