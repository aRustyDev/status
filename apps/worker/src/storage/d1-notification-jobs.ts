import { maintenanceBarrier, outsideMaintenance, overlappedMaintenance } from '../automation-maintenance'
import type { NotificationJob, NotificationJobStorage } from './contract'

export function enqueueTransition(db: D1Database, checkId: string, version: number, fingerprint: string, scheduledAt: number, status: 'up' | 'degraded' | 'down', observedAt = scheduledAt): D1PreparedStatement {
  const now = Date.now()
  return db.prepare(`INSERT OR IGNORE INTO notification_outbox (id,channel_id,channel_version,check_id,check_version,scheduled_at,status,created_at,updated_at,transition_generation,observed_at)
    SELECT ? || ':' || c.id,c.id,c.version,h.id,h.config_version,?,?,?,?,COALESCE(ns.generation,0) + CASE WHEN ns.check_id IS NULL THEN 0 ELSE 1 END,? FROM notification_channels c
    JOIN notification_channel_checks cc ON cc.channel_id=c.id JOIN http_checks h ON h.id=cc.check_id
    LEFT JOIN notification_transition_state ns ON ns.check_id=h.id AND ns.check_version=h.config_version
    WHERE c.enabled=1 AND h.id=? AND h.enabled=1 AND h.config_version=? AND ((ns.check_id IS NOT NULL AND ns.status<>?) OR (ns.check_id IS NULL AND ? IN ('down','degraded') AND NOT EXISTS (SELECT 1 FROM notification_transition_state existing WHERE existing.check_id=h.id))) AND ${outsideMaintenance}
      AND (h.last_scheduled_at IS NULL OR h.last_scheduled_at<?)
      AND EXISTS (SELECT 1 FROM endpoint_registry WHERE endpoint_id=h.endpoint_id AND fingerprint=?)
      AND EXISTS (SELECT 1 FROM http_check_results WHERE check_id=h.id AND config_version=h.config_version AND scheduled_at=? AND COALESCE(effective_status,status)=? AND dependency_affected=0)`)
    .bind(crypto.randomUUID(),scheduledAt,status,now,now,observedAt,checkId,version,status,status,observedAt,observedAt,scheduledAt,fingerprint,scheduledAt,status)
}


export function d1NotificationJobStorage(db: D1Database): NotificationJobStorage {
  return {
    async due(now, emailAvailable) {
      // The legacy-inert retry marker retains the association revision, so an
      // unlink/relink cannot revive work that was cancelled while it was queued.
      await db.prepare(`UPDATE notification_outbox AS o SET error_code='unavailable',updated_at=?
        WHERE o.state='failed' AND o.error_code GLOB 'retry_queued:*' AND NOT EXISTS (
          SELECT 1 FROM notification_channels c JOIN http_checks h ON h.id=o.check_id
          JOIN notification_channel_checks cc ON cc.channel_id=c.id AND cc.check_id=h.id
          WHERE c.id=o.channel_id AND c.enabled=1 AND c.version=o.channel_version
            AND c.association_version=CAST(substr(o.error_code,14) AS INTEGER)
            AND h.enabled=1 AND h.config_version=o.check_version)`).bind(now).run()
      // Supersede older transitions, including down→up→down cycles.
      await db.prepare(`UPDATE notification_outbox AS o SET state='failed',error_code='unavailable',updated_at=?
        WHERE (o.state='pending' OR (o.state='failed' AND o.error_code GLOB 'retry_queued:*')) AND EXISTS (SELECT 1 FROM http_checks h WHERE h.id=o.check_id AND h.transition_suppressed=0 AND ${maintenanceBarrier}
          AND NOT EXISTS (SELECT 1 FROM notification_transition_state ns WHERE ns.check_id=h.id AND ns.check_version=o.check_version AND ns.generation=o.transition_generation))`)
        .bind(now,now,now).run()
      // Do not repeat the last acknowledged status; defer the decision while an earlier send is in flight.
      await db.prepare(`UPDATE notification_outbox AS o SET state='failed',error_code='unavailable',updated_at=? WHERE (o.state='pending' OR (o.state='failed' AND o.error_code GLOB 'retry_queued:*'))
        AND EXISTS (SELECT 1 FROM notification_delivery_state d WHERE d.channel_id=o.channel_id AND d.check_id=o.check_id AND d.check_version=o.check_version AND d.channel_version=o.channel_version AND d.status=o.status)
        AND NOT EXISTS (SELECT 1 FROM notification_outbox earlier WHERE earlier.channel_id=o.channel_id AND earlier.check_id=o.check_id AND earlier.state='sending' AND earlier.scheduled_at<o.scheduled_at)`)
        .bind(now).run()
      // A recovery is meaningful only after this channel acknowledged an unhealthy event.
      await db.prepare(`UPDATE notification_outbox AS o SET state='failed',error_code='unavailable',updated_at=? WHERE (o.state='pending' OR (o.state='failed' AND o.error_code GLOB 'retry_queued:*')) AND o.status='up'
        AND NOT EXISTS (SELECT 1 FROM notification_delivery_state d WHERE d.channel_id=o.channel_id AND d.check_id=o.check_id AND d.check_version=o.check_version AND d.channel_version=o.channel_version AND d.status IN ('down','degraded'))
        AND NOT EXISTS (SELECT 1 FROM notification_outbox earlier WHERE earlier.channel_id=o.channel_id AND earlier.check_id=o.check_id AND earlier.check_version=o.check_version AND earlier.state='sending' AND earlier.status IN ('down','degraded') AND earlier.scheduled_at<o.scheduled_at)`)
        .bind(now).run()
      // An email send may have succeeded before a crash; never retry an expired claim.
      await db.prepare("UPDATE notification_outbox SET state='failed',error_code='delivery_failed',lease_token=NULL,lease_until=NULL,updated_at=? WHERE state='sending' AND lease_until<? AND channel_id IN (SELECT id FROM notification_channels WHERE channel_type='email')").bind(now,now).run()
      await db.prepare(`UPDATE notification_outbox AS o SET state='failed',error_code='delivery_failed',lease_token=NULL,lease_until=NULL,updated_at=?
        WHERE (o.state='pending' OR (o.state='failed' AND o.error_code GLOB 'retry_queued:*') OR (o.state='sending' AND o.lease_until<?)) AND (o.attempts>=3+o.manual_retry OR (o.created_at<?
          AND NOT EXISTS (SELECT 1 FROM http_checks h WHERE h.id=o.check_id AND ${overlappedMaintenance})))`)
        .bind(now,now,now - 3_600_000,now).run()
      await db.prepare("DELETE FROM notification_outbox WHERE id IN (SELECT id FROM notification_outbox WHERE state IN ('sent','failed') AND updated_at<? LIMIT 500)").bind(now - 86_400_000).run()
      await db.prepare('DELETE FROM notification_test_deliveries WHERE id IN (SELECT id FROM notification_test_deliveries WHERE created_at<? LIMIT 500)').bind(now - 86_400_000).run()
      const jobs = (await db.prepare(`SELECT o.id,o.channel_id,o.channel_version,o.check_id,o.check_version,o.scheduled_at,o.status,o.attempts,o.manual_retry,o.transition_generation,c.channel_type,c.association_version FROM notification_outbox o
        JOIN http_checks h ON h.id=o.check_id JOIN notification_channels c ON c.id=o.channel_id
        WHERE h.transition_suppressed=0 AND ${maintenanceBarrier} AND attempts<3+o.manual_retry AND (state='pending' OR (state='failed' AND o.error_code GLOB 'retry_queued:*') OR (state='sending' AND lease_until<?))
        AND (c.channel_type<>'email' OR ?=1)
        AND NOT EXISTS (SELECT 1 FROM notification_outbox earlier WHERE earlier.channel_id=o.channel_id
          AND earlier.check_id=o.check_id AND (earlier.state IN ('pending','sending') OR (earlier.state='failed' AND earlier.error_code GLOB 'retry_queued:*'))
          AND (earlier.scheduled_at<o.scheduled_at OR (earlier.scheduled_at=o.scheduled_at AND earlier.id<o.id)))
        ORDER BY o.scheduled_at,o.created_at LIMIT 20`).bind(now,now,now,emailAvailable?1:0).all<NotificationJob>()).results
      return jobs
    },
    async claim(job, lease, now) {
      await db.prepare(`UPDATE notification_outbox AS o SET state='failed',error_code='delivery_failed',lease_token=NULL,lease_until=NULL,updated_at=?
        WHERE o.id=? AND (o.state='pending' OR (o.state='failed' AND o.error_code GLOB 'retry_queued:*') OR (o.state='sending' AND o.lease_until<?)) AND o.created_at<?
          AND NOT EXISTS (SELECT 1 FROM http_checks h WHERE h.id=o.check_id AND ${overlappedMaintenance})`).bind(now,job.id,now,now-3_600_000,now).run()
      const claim = await db.prepare(`UPDATE notification_outbox AS o SET state='sending',error_code=NULL,lease_token=?,lease_until=?,attempts=attempts+1,updated_at=? WHERE o.id=? AND o.attempts<3+o.manual_retry AND (o.state='pending' OR (o.state='failed' AND o.error_code GLOB 'retry_queued:*' AND EXISTS (
        SELECT 1 FROM notification_channels c JOIN http_checks h ON h.id=o.check_id JOIN notification_channel_checks cc ON cc.channel_id=c.id AND cc.check_id=h.id
        WHERE c.id=o.channel_id AND c.enabled=1 AND c.version=o.channel_version AND c.association_version=CAST(substr(o.error_code,14) AS INTEGER) AND h.enabled=1 AND h.config_version=o.check_version)) OR (o.state='sending' AND o.lease_until<?))
        AND (? <> 'email' OR o.attempts=0) AND (o.created_at>=? OR EXISTS (SELECT 1 FROM http_checks h WHERE h.id=o.check_id AND ${overlappedMaintenance}))`)
        .bind(lease,now+15_000,now,job.id,now,job.channel_type,now-3_600_000,now).run()
      return !!claim.meta.changes
    },
    async renamed(job, lease) {
      return !!await db.prepare(`SELECT 1 FROM notification_outbox o JOIN notification_channels c ON c.id=o.channel_id
        WHERE o.id=? AND o.state='sending' AND o.lease_token=? AND o.channel_version<>? AND c.version=o.channel_version`)
        .bind(job.id,lease,job.channel_version).first()
    },
    async blocked(job, lease, now) {
      return !!await db.prepare(`SELECT 1 FROM notification_outbox o
        JOIN http_checks h ON h.id=o.check_id
        JOIN notification_channels c ON c.id=o.channel_id
        JOIN notification_channel_checks cc ON cc.channel_id=c.id AND cc.check_id=h.id
        WHERE o.id=? AND o.state='sending' AND o.lease_token=? AND c.enabled=1 AND c.version=o.channel_version
          AND h.enabled=1 AND h.config_version=o.check_version
          AND (h.transition_suppressed<>0 OR NOT ${maintenanceBarrier})`)
        .bind(job.id,lease,now,now).first()
    },
    async finish(job, lease, result, now) {
      const state = result === 'sent' ? 'sent' : result === 'deferred' && job.manual_retry ? 'failed' : result === 'unavailable' || (result !== 'deferred' && (job.channel_type === 'email' || job.attempts + 1 >= 3 + job.manual_retry)) ? 'failed' : 'pending'
      const attempt = db.prepare(`INSERT INTO notification_attempts (delivery_id,attempt_number,completed_at,result)
        SELECT id,attempts,?,? FROM notification_outbox WHERE id=? AND state='sending' AND lease_token=?`)
        .bind(now,result,job.id,lease)
      if (result === 'sent') {
        await db.batch([
          attempt,
          db.prepare(`INSERT INTO notification_delivery_state (channel_id,check_id,check_version,channel_version,status)
            SELECT o.channel_id,o.check_id,o.check_version,o.channel_version,o.status FROM notification_outbox o JOIN notification_channels c ON c.id=o.channel_id AND c.version=o.channel_version WHERE o.id=? AND o.state='sending' AND o.lease_token=?
            ON CONFLICT(channel_id,check_id) DO UPDATE SET check_version=excluded.check_version,channel_version=excluded.channel_version,status=excluded.status`).bind(job.id,lease),
          db.prepare("UPDATE notification_outbox SET state='sent',error_code=NULL,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_token=?").bind(now,job.id,lease),
        ])
      } else {
        const update = db.prepare('UPDATE notification_outbox SET state=?,error_code=?,attempts=attempts-?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_token=?')
          .bind(state,result === 'deferred' ? (job.manual_retry ? `retry_queued:${job.association_version}` : null) : result,result === 'deferred' ? 1 : 0,now,job.id,lease)
        if (result === 'deferred') await update.run()
        else await db.batch([attempt, update])
      }
    },
  }
}
