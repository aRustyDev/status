import type { DeliveryHistoryStorage, HistoryRow } from './contract'

const notificationRows = `
  SELECT o.id, o.created_at AS createdAt, o.updated_at AS updatedAt, m.name AS monitorName,
    o.status AS monitorStatus, CASE WHEN o.state='failed' AND o.error_code GLOB 'retry_queued:*' THEN 'pending' ELSE o.state END AS state, o.channel_id AS channelId, c.name AS channelName,
    c.channel_type AS channelType, CASE WHEN o.status='up' THEN 'recovery' ELSE 'alert' END AS event,
    o.attempts AS attemptCount, CASE WHEN o.error_code IN ('unavailable','delivery_failed') THEN o.error_code ELSE NULL END AS errorCode,
    CASE WHEN o.state='failed' AND o.attempts=3 AND o.manual_retry=0 AND o.error_code='delivery_failed'
      AND o.created_at>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)-3600000
      AND c.channel_type='webhook' AND c.enabled=1 AND c.version=o.channel_version
      AND h.enabled=1 AND h.config_version=o.check_version
      AND EXISTS (SELECT 1 FROM notification_channel_checks cc WHERE cc.channel_id=c.id AND cc.check_id=h.id)
      AND EXISTS (SELECT 1 FROM notification_transition_state ns WHERE ns.check_id=h.id AND ns.check_version=h.config_version AND ns.generation=o.transition_generation)
      AND EXISTS (SELECT 1 FROM vault_secrets v WHERE v.id=c.secret_id AND v.vault_id=c.vault_id AND v.type='value')
      THEN 1 ELSE 0 END AS canRetry
  FROM notification_outbox o JOIN notification_channels c ON c.id=o.channel_id
  JOIN http_checks h ON h.id=o.check_id JOIN components m ON m.id=h.component_id
  UNION ALL
  SELECT t.id, t.created_at, t.created_at, NULL, NULL,
    CASE WHEN t.result='sent' THEN 'sent' ELSE 'failed' END, t.channel_id, c.name,
    c.channel_type, 'test', 1, CASE WHEN t.result='sent' THEN NULL ELSE t.result END, 0
  FROM notification_test_deliveries t JOIN notification_channels c ON c.id=t.channel_id`
const actionRows = `SELECT o.id, o.created_at AS createdAt, o.updated_at AS updatedAt, m.name AS monitorName,
  o.status AS monitorStatus, o.state, o.action_id AS actionId, a.name AS actionName
  FROM worker_action_outbox o JOIN worker_actions a ON a.id=o.action_id
  JOIN http_checks h ON h.id=o.check_id JOIN components m ON m.id=h.component_id`


export function d1DeliveryHistoryStorage(db: D1Database): DeliveryHistoryStorage {
  return {
    async available() {
      const result = await db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN ('notification_attempts','notification_test_deliveries')").first<{count:number}>()
      return result?.count === 2
    },
    endpointForChannel(id) { return db.prepare('SELECT endpoint_id AS endpointId,endpoint_fingerprint AS fingerprint FROM notification_channels WHERE id=?').bind(id).first<{endpointId:string;fingerprint:string}>() },
    endpointForDelivery(id) { return db.prepare(`SELECT c.endpoint_id AS endpointId,c.endpoint_fingerprint AS fingerprint FROM notification_outbox o
      JOIN notification_channels c ON c.id=o.channel_id WHERE o.id=? AND c.channel_type='webhook'`).bind(id).first<{endpointId:string;fingerprint:string}>() },
    item(kind,id) {
      const source = kind === 'notifications' ? notificationRows : actionRows
      return db.prepare(`SELECT * FROM (${source}) WHERE id=?`).bind(id).first<HistoryRow>()
    },
    async attempts(id) {
      return (await db.prepare("SELECT attempt_number AS attemptNumber,completed_at AS completedAt,CASE WHEN result IN ('sent','delivery_failed','unavailable') THEN result ELSE 'unavailable' END AS result FROM notification_attempts WHERE delivery_id=? ORDER BY attempt_number").bind(id).all<Record<string, unknown>>()).results
    },
    async page(kind,filters,limit,offset) {
      const source = kind === 'notifications' ? notificationRows : actionRows
      const fields = kind === 'notifications' ? ['state', 'channelId', 'event'] : ['state', 'actionId']
      const entries = fields.flatMap(field => filters[field] ? [[field, filters[field]]] : [])
      const where = entries.length ? ` WHERE ${entries.map(([field]) => `${field}=?`).join(' AND ')}` : ''
      const values = entries.map(([,value]) => value)
      const count = await db.prepare(`SELECT COUNT(*) AS count FROM (${source})${where}`).bind(...values).first<{count:number}>()
      const rows = await db.prepare(`SELECT * FROM (${source})${where} ORDER BY createdAt DESC,id DESC LIMIT ? OFFSET ?`).bind(...values,limit,offset).all<HistoryRow>()
      const choices = kind === 'notifications'
        ? (await db.prepare('SELECT id,name FROM notification_channels ORDER BY name,id').all<{id:string;name:string}>()).results
        : (await db.prepare('SELECT id,name FROM worker_actions ORDER BY name,id').all<{id:string;name:string}>()).results
      return {items: rows.results, total: count?.count ?? 0, filters: choices}
    },
    async retry(id,actor,channel,now) {
      const eligibility = `id=? AND state='failed' AND attempts=3 AND manual_retry=0 AND error_code='delivery_failed' AND created_at>?
    AND EXISTS (SELECT 1 FROM users u WHERE u.id=? AND u.role='admin' AND u.version=? AND u.email=?)
    AND EXISTS (SELECT 1 FROM notification_channels c JOIN http_checks h ON h.id=notification_outbox.check_id
      JOIN notification_channel_checks cc ON cc.channel_id=c.id AND cc.check_id=h.id
      JOIN notification_transition_state ns ON ns.check_id=h.id AND ns.check_version=h.config_version
      JOIN vault_secrets v ON v.id=c.secret_id AND v.vault_id=c.vault_id AND v.type='value'
      WHERE c.id=notification_outbox.channel_id AND c.enabled=1 AND c.channel_type='webhook' AND c.version=notification_outbox.channel_version
      AND c.endpoint_id=? AND c.endpoint_fingerprint=? AND h.enabled=1 AND h.config_version=notification_outbox.check_version
      AND ns.generation=notification_outbox.transition_generation)`
      const args = [id,now-3_600_000,actor.id,actor.version,actor.email,channel.endpointId,channel.fingerprint]
      const result = await db.batch([
    db.prepare(`INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
      SELECT ?,?,'retry','notification_delivery',?,?, '{}' WHERE EXISTS (SELECT 1 FROM notification_outbox WHERE ${eligibility})`)
      .bind(crypto.randomUUID(),actor.email,id,now,...args),
    // Keep the queued retry invisible to older probe versions until a compatible
    // probe claims it. Legacy probes treat pending rows with three attempts as failed.
    db.prepare(`UPDATE notification_outbox SET manual_retry=1,error_code='retry_queued:' || (SELECT association_version FROM notification_channels WHERE id=notification_outbox.channel_id),updated_at=? WHERE ${eligibility}`).bind(now,...args),
  ])
      return !!result[1]?.meta.changes
    },
  }
}
