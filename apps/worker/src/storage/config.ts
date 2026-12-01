import type { ApplicationStorage } from './contract'
import { d1IdentityStorage } from './d1-identities'
import { d1SchedulerStorage } from './d1-probe'
import { d1RecordStorage } from './d1-records'
import { d1ComponentStorage } from './d1-components'
import { findReceipt } from './d1-idempotency'
import { d1MonitorStorage } from './d1-monitors'
import { d1AuxiliaryStorage } from './d1-auxiliary'
import { d1ActionJobStorage } from './d1-action-jobs'
import { resolveActionCredentialSnapshot, resolveChannelCredentialSnapshot, resolveMonitorCredentialSnapshot, resolveMonitorHeaderSnapshots } from './d1-vault-resolver'
import { d1NotificationJobStorage } from './d1-notification-jobs'
import { d1NotificationDeliveryStorage } from './d1-notification-delivery'
import { d1VaultStorage } from './d1-vault'
import { d1ActionConfigurationStorage } from './d1-action-config'
import { d1ChannelConfigurationStorage } from './d1-channel-config'
import { d1DeliveryHistoryStorage } from './d1-delivery-history'
import { syncD1GatusCatalog } from './d1-gatus-catalog'
import { storageBackend, StorageConfigurationError } from './selection'

export { StorageConfigurationError } from './selection'

export function resolveStorage(env: { DB?: unknown; STATUS_STORAGE_BACKEND?: unknown }): ApplicationStorage {
  storageBackend(env.STATUS_STORAGE_BACKEND)
  const db = env.DB
  if (!db || typeof db !== 'object' || !('prepare' in db) || typeof db.prepare !== 'function' ||
      !('batch' in db) || typeof db.batch !== 'function') {
    throw new StorageConfigurationError()
  }
  const binding = db as D1Database
  return {
    identities: d1IdentityStorage(binding),
    scheduler: d1SchedulerStorage(binding),
    records: d1RecordStorage(binding),
    components: d1ComponentStorage(binding),
    receipts: { find: receipt => findReceipt(binding, receipt) },
    monitors: d1MonitorStorage(binding),
    auxiliary: d1AuxiliaryStorage(binding),
    actionJobs: d1ActionJobStorage(binding),
    credentials: {
      action: (key, actionId, version) => resolveActionCredentialSnapshot(binding, key, actionId, version),
      channel: (key, channelId, version) => resolveChannelCredentialSnapshot(binding, key, channelId, version),
      monitor: (key, checkId, version) => resolveMonitorCredentialSnapshot(binding, key, checkId, version),
      headers: (key, checkId, version) => resolveMonitorHeaderSnapshots(binding, key, checkId, version),
    },
    notificationJobs: d1NotificationJobStorage(binding),
    notificationDelivery: d1NotificationDeliveryStorage(binding),
    vault: d1VaultStorage(binding),
    actions: d1ActionConfigurationStorage(binding),
    channels: d1ChannelConfigurationStorage(binding),
    history: d1DeliveryHistoryStorage(binding),
    gatus: { sync: (catalog, now) => syncD1GatusCatalog(binding, catalog, now) },
  }
}
