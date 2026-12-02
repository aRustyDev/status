import type { AlertChannel, AuxiliaryStorage, Dependency } from './contract'

export function d1AuxiliaryStorage(db: D1Database): AuxiliaryStorage {
  return {
    async secretExists(vaultId, secretId, type) {
      return !!await db.prepare('SELECT id FROM vault_secrets WHERE id=? AND vault_id=? AND type=?').bind(secretId, vaultId, type).first()
    },
    async alertChannels() {
      return (await db.prepare(`SELECT c.id,c.name,c.channel_type AS type,c.enabled,c.version,c.endpoint_id,c.endpoint_fingerprint,
        c.recipient_id,c.email_fingerprint,vs.id AS secret_present FROM notification_channels c
        LEFT JOIN vault_secrets vs ON vs.id=c.secret_id AND vs.vault_id=c.vault_id AND vs.type='value' ORDER BY c.name,c.id`).all<AlertChannel>()).results
    },
    async alertLinks() {
      return (await db.prepare('SELECT component_id,channel_id FROM monitor_notification_channels ORDER BY channel_id')
        .all<{ component_id: string; channel_id: string }>()).results
    },
    async dependencyLinks() {
      return (await db.prepare('SELECT dependent_id,depends_on_id FROM monitor_dependencies ORDER BY depends_on_id').all<Dependency>()).results
    },
    async beginFallbackUpdate(actor, enabled) {
      const result = await db.prepare(`INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
        SELECT ?,?,'update_attempt','static_mirror','fallback',?,? FROM users
        WHERE id=? AND role='admin' AND version=? AND email=?`)
        .bind(crypto.randomUUID(), actor.email, Date.now(), JSON.stringify({ enabled }), actor.id, actor.version, actor.email).run()
      return Number(result.meta.changes) > 0
    },
    async finishFallbackUpdate(actorEmail, enabled) {
      await db.prepare('INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details) VALUES (?,?,?,?,?,?,?)')
        .bind(crypto.randomUUID(), actorEmail, 'update', 'static_mirror', 'fallback', Date.now(), JSON.stringify({ enabled })).run()
    },
    async recordBackup(actorEmail, backupId) {
      await db.prepare('INSERT OR IGNORE INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details) VALUES (?,?,?,?,?,?,?)')
        .bind(`backup-${backupId}`, actorEmail, 'create', 'backup', backupId, Date.now(), '{}').run()
    },
    async databaseReady() {
      await db.prepare('SELECT 1 AS available').first()
    },
    async monitoredHealth() {
      return (await db.prepare(`SELECT h.endpoint_id, h.interval_minutes, h.last_result_at, r.fingerprint
        FROM http_checks h LEFT JOIN endpoint_registry r ON r.endpoint_id=h.endpoint_id WHERE h.enabled=1`)
        .all<{ endpoint_id: string; interval_minutes: number; last_result_at: number | null; fingerprint: string | null }>()).results
    },
    async activeGatusSources() {
      return (await db.prepare('SELECT kind, source_key, source_name, source_group, stale_after_seconds, advisory FROM gatus_sources WHERE active=1')
        .all<{ kind: 'endpoint' | 'suite'; source_key: string; source_name: string; source_group: string; stale_after_seconds: number; advisory: number }>()).results
    },
  }
}
