import { enqueueTransition } from './d1-notification-jobs'
import { enqueueActionTransition } from './d1-action-jobs'

import type { ApprovedEndpoint, Check, Result, SchedulerStorage } from './contract'

export async function saveResult(db: D1Database, check: Check, fingerprint: string, scheduledAt: number, result: Result, channelsEnabled: boolean, actionsEnabled: boolean, validEndpoints: ApprovedEndpoint[]): Promise<boolean> {
  const results = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO http_check_results
      (check_id, config_version, scheduled_at, completed_at, status, effective_status, http_status, latency_ms)
      SELECT id, config_version, ?, ?, ?, ?, ?, ? FROM http_checks
      WHERE id = ? AND enabled = 1 AND config_version = ?
      AND EXISTS (SELECT 1 FROM endpoint_registry WHERE endpoint_id = http_checks.endpoint_id AND fingerprint = ?)`)
      .bind(scheduledAt, result.completedAt, result.status, result.effectiveStatus, result.httpStatus, result.latencyMs, check.id, check.config_version, fingerprint),
    db.prepare(`UPDATE http_check_results SET dependency_causes = COALESCE((
      SELECT json_group_array(d.depends_on_id) FROM monitor_dependencies d
      JOIN http_checks prerequisite ON prerequisite.component_id=d.depends_on_id
      JOIN endpoint_registry registry ON registry.endpoint_id=prerequisite.endpoint_id
      JOIN json_each(?) approved ON json_extract(approved.value, '$.id')=prerequisite.endpoint_id
        AND json_extract(approved.value, '$.fingerprint')=registry.fingerprint
      WHERE d.dependent_id=(SELECT component_id FROM http_checks WHERE id=?)
        AND prerequisite.enabled=1 AND prerequisite.transition_suppressed=0
        AND prerequisite.last_result_at IS NOT NULL AND prerequisite.last_result_at>=? - prerequisite.interval_minutes*180000
        AND (CASE WHEN prerequisite.dependency_scheduled_at=prerequisite.last_scheduled_at AND prerequisite.dependency_affected=1 THEN 'affected'
          WHEN prerequisite.last_effective_scheduled_at=prerequisite.last_scheduled_at THEN COALESCE(prerequisite.last_effective_status,prerequisite.last_status)
          ELSE prerequisite.last_status END) IN ('down','degraded','affected')
    ), '[]') WHERE check_id=? AND config_version=? AND scheduled_at=? AND ?=0
      AND EXISTS (SELECT 1 FROM http_checks WHERE id=? AND (last_scheduled_at IS NULL OR last_scheduled_at<?))`)
      .bind(JSON.stringify(validEndpoints), check.id, result.completedAt, check.id, check.config_version, scheduledAt, result.credentialUnavailable ? 1 : 0, check.id, scheduledAt),
    db.prepare(`UPDATE http_check_results SET dependency_affected=CASE WHEN json_array_length(dependency_causes)>0 THEN 1 ELSE 0 END
      WHERE check_id=? AND config_version=? AND scheduled_at=? AND EXISTS
        (SELECT 1 FROM http_checks WHERE id=? AND (last_scheduled_at IS NULL OR last_scheduled_at<?))`)
      .bind(check.id, check.config_version, scheduledAt, check.id, scheduledAt),
    ...(!result.credentialUnavailable && channelsEnabled ? [enqueueTransition(db, check.id, check.config_version, fingerprint, scheduledAt, result.effectiveStatus, result.completedAt)] : []),
    ...(!result.credentialUnavailable && actionsEnabled ? [enqueueActionTransition(db, check.id, check.config_version, fingerprint, scheduledAt, result.effectiveStatus, result.completedAt)] : []),
    db.prepare(`UPDATE http_checks SET transition_suppressed = ?, last_scheduled_at = ?,
      last_result_at = (SELECT completed_at FROM http_check_results WHERE check_id = ? AND config_version = ? AND scheduled_at = ?),
      last_status = (SELECT status FROM http_check_results WHERE check_id = ? AND config_version = ? AND scheduled_at = ?),
      last_effective_status = (SELECT effective_status FROM http_check_results WHERE check_id = ? AND config_version = ? AND scheduled_at = ?),
      last_effective_scheduled_at = ?,
      dependency_affected = (SELECT dependency_affected FROM http_check_results WHERE check_id = ? AND config_version = ? AND scheduled_at = ?),
      dependency_causes = (SELECT dependency_causes FROM http_check_results WHERE check_id = ? AND config_version = ? AND scheduled_at = ?),
      dependency_scheduled_at = ?,
      last_http_status = (SELECT http_status FROM http_check_results WHERE check_id = ? AND config_version = ? AND scheduled_at = ?),
      last_latency_ms = (SELECT latency_ms FROM http_check_results WHERE check_id = ? AND config_version = ? AND scheduled_at = ?)
      WHERE id = ? AND enabled = 1 AND config_version = ? AND (last_scheduled_at IS NULL OR last_scheduled_at < ?)
      AND EXISTS (SELECT 1 FROM http_check_results WHERE check_id = ? AND config_version = ? AND scheduled_at = ?)
      AND EXISTS (SELECT 1 FROM endpoint_registry WHERE endpoint_id = http_checks.endpoint_id AND fingerprint = ?)`)
      .bind(result.credentialUnavailable ? 1 : 0, scheduledAt,
        check.id, check.config_version, scheduledAt,
        check.id, check.config_version, scheduledAt,
        check.id, check.config_version, scheduledAt, scheduledAt,
        check.id, check.config_version, scheduledAt,
        check.id, check.config_version, scheduledAt, scheduledAt,
        check.id, check.config_version, scheduledAt,
        check.id, check.config_version, scheduledAt,
        check.id, check.config_version, scheduledAt,
        check.id, check.config_version, scheduledAt, fingerprint),
    ...(!result.credentialUnavailable ? [db.prepare(`INSERT INTO notification_transition_state (check_id,check_version,status)
      SELECT h.id,h.config_version,CASE WHEN h.dependency_affected=1 THEN 'affected' ELSE ? END
      FROM http_checks h WHERE h.id=? AND h.config_version=? AND h.last_scheduled_at=?
      AND EXISTS (SELECT 1 FROM http_check_results r WHERE r.check_id=h.id AND r.config_version=h.config_version AND r.scheduled_at=? AND COALESCE(r.effective_status,r.status)=?)
      AND NOT EXISTS (SELECT 1 FROM maintenance m WHERE m.cancelled=0 AND m.starts_at<=? AND m.ends_at>?
        AND (NOT EXISTS (SELECT 1 FROM maintenance_components mc WHERE mc.maintenance_id=m.id)
          OR EXISTS (SELECT 1 FROM maintenance_components mc WHERE mc.maintenance_id=m.id AND mc.component_id=h.component_id)))
      ON CONFLICT(check_id) DO UPDATE SET generation=notification_transition_state.generation + CASE WHEN notification_transition_state.check_version<>excluded.check_version OR notification_transition_state.status<>excluded.status THEN 1 ELSE 0 END,check_version=excluded.check_version,status=excluded.status`)
      .bind(result.effectiveStatus,check.id,check.config_version,scheduledAt,scheduledAt,result.effectiveStatus,result.completedAt,result.completedAt)] : []),
    ...(!result.credentialUnavailable ? [db.prepare(`INSERT INTO automation_transition_state (check_id,check_version,status)
      SELECT h.id,h.config_version,? FROM http_checks h WHERE h.id=? AND h.config_version=? AND h.last_scheduled_at=?
      AND EXISTS (SELECT 1 FROM http_check_results r WHERE r.check_id=h.id AND r.config_version=h.config_version AND r.scheduled_at=? AND COALESCE(r.effective_status,r.status)=?)
      AND NOT EXISTS (SELECT 1 FROM maintenance m WHERE m.cancelled=0 AND m.starts_at<=? AND m.ends_at>?
        AND (NOT EXISTS (SELECT 1 FROM maintenance_components mc WHERE mc.maintenance_id=m.id)
          OR EXISTS (SELECT 1 FROM maintenance_components mc WHERE mc.maintenance_id=m.id AND mc.component_id=h.component_id)))
      ON CONFLICT(check_id) DO UPDATE SET generation=automation_transition_state.generation + CASE WHEN automation_transition_state.check_version<>excluded.check_version OR automation_transition_state.status<>excluded.status THEN 1 ELSE 0 END,check_version=excluded.check_version,status=excluded.status`)
      .bind(result.effectiveStatus,check.id,check.config_version,scheduledAt,scheduledAt,result.effectiveStatus,result.completedAt,result.completedAt)] : []),
  ])
  return Number(results[0].meta.changes) > 0
}

export function d1SchedulerStorage(db: D1Database): SchedulerStorage {
  return {
    async endpointIdentities() {
      return (await db.prepare('SELECT endpoint_id, fingerprint FROM endpoint_registry').all<{ endpoint_id: string; fingerprint: string }>()).results
    },
    async enabledChecks() {
      return (await db.prepare('SELECT id, component_id, endpoint_id, interval_minutes, expected_status, config_version, last_scheduled_at, advanced_config FROM http_checks WHERE enabled = 1 ORDER BY id').all<Check>()).results
    },
    async dependencies() {
      return (await db.prepare('SELECT dependent_id, depends_on_id FROM monitor_dependencies').all<{ dependent_id: string; depends_on_id: string }>()).results
    },
    saveResult(check, fingerprint, scheduledAt, result, channelsEnabled, actionsEnabled, validEndpoints) {
      return saveResult(db, check, fingerprint, scheduledAt, result, channelsEnabled, actionsEnabled, validEndpoints)
    },
    async purgeResultsBefore(timestamp) {
      await db.prepare('DELETE FROM http_check_results WHERE scheduled_at < ?').bind(timestamp).run()
    },
    savedCheck(id, version) {
      return db.prepare('SELECT id,component_id,endpoint_id,interval_minutes,expected_status,config_version,last_scheduled_at,advanced_config FROM http_checks WHERE id=? AND config_version=?')
        .bind(id, version).first<Check>()
    },
    async fingerprint(endpointId) {
      const row = await db.prepare('SELECT fingerprint FROM endpoint_registry WHERE endpoint_id = ?').bind(endpointId).first<{ fingerprint: string }>()
      return row?.fingerprint ?? null
    },
    async matchesSnapshot(check) {
      const row = await db.prepare('SELECT endpoint_id, advanced_config FROM http_checks WHERE id=? AND config_version=?')
        .bind(check.id, check.config_version).first<{ endpoint_id: string; advanced_config: string | null }>()
      return !!row && row.endpoint_id === check.endpoint_id && row.advanced_config === check.advanced_config
    },
    async credentialsCurrent(check, fingerprint, credential, headers) {
      const basicJoin = credential ? " JOIN vault_secrets v ON v.id=? AND v.vault_id=? AND v.type='userpass' AND v.version=? AND v.nonce=?" : ''
      const checks = headers.map(() => " AND EXISTS (SELECT 1 FROM vault_secrets s WHERE s.id=? AND s.vault_id=? AND s.type='value' AND s.version=? AND s.nonce=?)").join('')
      const parameters: (string | number)[] = credential ? [credential.secretId, credential.vaultId, credential.version, credential.nonce] : []
      parameters.push(check.id, check.config_version, check.endpoint_id, fingerprint)
      for (const header of headers) parameters.push(header.secretId, header.vaultId, header.version, header.nonce)
      const row = await db.prepare(`SELECT c.advanced_config AS advanced_config FROM http_checks c JOIN endpoint_registry r ON r.endpoint_id=c.endpoint_id${basicJoin}
        WHERE c.id=? AND c.config_version=? AND c.endpoint_id=? AND r.fingerprint=?${checks}`).bind(...parameters).first<{ advanced_config: string | null }>()
      return !!row && row.advanced_config === check.advanced_config
    },
  }
}
