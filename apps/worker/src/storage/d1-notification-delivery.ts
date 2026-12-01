import { maintenanceBarrier, nextMaintenanceStart, overlappedMaintenance } from '../automation-maintenance'
import type { NotificationChannel, NotificationDeliveryStorage, NotificationLease } from './contract'

export function d1NotificationDeliveryStorage(db: D1Database): NotificationDeliveryStorage {
  return {
    channel(id, version) {
      return db.prepare('SELECT id,endpoint_id,endpoint_fingerprint,enabled,version,channel_type,recipient_id,email_fingerprint FROM notification_channels WHERE id=? AND version=?')
        .bind(id, version).first<NotificationChannel>()
    },
    async linked(channelId, checkId, checkVersion) {
      return !!await db.prepare(`SELECT 1 AS present FROM notification_channel_checks cc JOIN http_checks h ON h.id=cc.check_id WHERE cc.channel_id=? AND cc.check_id=? AND h.enabled=1 AND h.config_version=?`)
        .bind(channelId, checkId, checkVersion).first()
    },
    async active(channelId, version, requireEnabled, channelType) {
      const projection = channelType === 'email' ? '1' : '1 AS present'
      return !!await db.prepare(`SELECT ${projection} FROM notification_channels WHERE id=? AND version=?${requireEnabled ? ' AND enabled=1' : ''}`).bind(channelId, version).first()
    },
    async monitorName(channelId, event, now) {
      const result = await db.prepare(`SELECT c.name FROM notification_outbox o JOIN http_checks h ON h.id=o.check_id
        JOIN components c ON c.id=h.component_id JOIN notification_channel_checks cc ON cc.check_id=h.id AND cc.channel_id=o.channel_id
        JOIN notification_transition_state ns ON ns.check_id=h.id AND ns.check_version=h.config_version AND ns.generation=o.transition_generation
        WHERE o.id=? AND o.channel_id=? AND o.state='sending' AND o.lease_token=? AND h.enabled=1 AND h.config_version=? AND h.transition_suppressed=0 AND ${maintenanceBarrier}`)
        .bind(event.deliveryId, channelId, event.leaseToken, event.checkVersion, now, now).first<{ name: string }>()
      return result?.name ?? null
    },
    emailLease(channelId, version, event, now) {
      return db.prepare(`SELECT o.created_at AS createdAt,o.lease_until AS leaseUntil,${overlappedMaintenance} AS maintenanceExempt,${nextMaintenanceStart} AS nextMaintenance FROM notification_outbox o JOIN http_checks h ON h.id=o.check_id JOIN notification_transition_state ns ON ns.check_id=h.id AND ns.check_version=h.config_version AND ns.generation=o.transition_generation JOIN notification_channels c ON c.id=o.channel_id JOIN notification_channel_checks cc ON cc.channel_id=c.id AND cc.check_id=h.id WHERE o.id=? AND o.state='sending' AND o.lease_token=? AND c.id=? AND c.enabled=1 AND c.version=? AND h.enabled=1 AND h.config_version=? AND h.transition_suppressed=0 AND ${maintenanceBarrier}`)
        .bind(now, now, event.deliveryId, event.leaseToken, channelId, version, event.checkVersion, now, now).first<NotificationLease>()
    },
    webhookLease(channelId, version, event, credential, now) {
      return db.prepare(`SELECT o.created_at AS createdAt,o.lease_until AS leaseUntil,${overlappedMaintenance} AS maintenanceExempt,${nextMaintenanceStart} AS nextMaintenance FROM notification_outbox o JOIN http_checks h ON h.id=o.check_id
        JOIN notification_transition_state ns ON ns.check_id=h.id AND ns.check_version=h.config_version AND ns.generation=o.transition_generation
        JOIN notification_channels c ON c.id=o.channel_id JOIN notification_channel_checks cc ON cc.channel_id=c.id AND cc.check_id=h.id
        JOIN vault_secrets v ON v.id=c.secret_id AND v.vault_id=c.vault_id AND v.type='value'
        WHERE o.id=? AND o.state='sending' AND o.lease_token=? AND c.id=? AND c.version=? AND c.enabled=1
          AND h.enabled=1 AND h.config_version=? AND h.transition_suppressed=0
          AND v.id=? AND v.vault_id=? AND v.version=? AND v.nonce=? AND ${maintenanceBarrier}`)
        .bind(now, now, event.deliveryId, event.leaseToken, channelId, version, event.checkVersion, credential.secretId, credential.vaultId, credential.version, credential.nonce, now, now).first<NotificationLease>()
    },
    async credentialCurrent(channelId, version, credential) {
      return !!await db.prepare(`SELECT 1 FROM notification_channels c JOIN vault_secrets v ON v.id=c.secret_id AND v.vault_id=c.vault_id AND v.type='value' WHERE c.id=? AND c.version=? AND v.id=? AND v.vault_id=? AND v.version=? AND v.nonce=?`)
        .bind(channelId, version, credential.secretId, credential.vaultId, credential.version, credential.nonce).first()
    },
  }
}
