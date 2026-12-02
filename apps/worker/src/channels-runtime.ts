import { endpointFingerprint, parseEndpoints, type Endpoint } from './endpoint-config'
import { resolveStorage } from './storage/config'
import type { NotificationEvent, NotificationJob, NotificationResult } from './storage/contract'

export { enqueueTransition } from './storage/d1-notification-jobs'
import { emailReady, sendApprovedEmail, type EmailChannelEnv } from './email-channel'

/** Only the in-process scheduler and the authenticated channel-test route call this module. */
export type ChannelEnvironment = EmailChannelEnv & { DB: D1Database; CHANNEL_ENDPOINTS?: string; CHANNELS_READY?: string; VAULT_ENCRYPTION_KEY?: string; [key: string]: unknown }
export type ChannelResult = NotificationResult

export function channelEndpoints(value: string | undefined): Map<string, Endpoint> {
  try { return new Map([...parseEndpoints(value ?? '[]')].filter(([, endpoint]) => new URL(endpoint.url).protocol === 'https:')) } catch { return new Map() }
}

/** Credentials are resolved only from the persisted channel and its exact version. */
export async function sendChannel(env: ChannelEnvironment, channelId: string, version: number, event: NotificationEvent, requireEnabled: boolean): Promise<ChannelResult> {
  try {
    if (env.CHANNELS_READY !== 'true') return 'unavailable'
    const storage = resolveStorage(env)
    const channel = await storage.notificationDelivery.channel(channelId, version)
    if (!channel || (requireEnabled && channel.enabled !== 1)) return 'unavailable'
    if (event.checkId && (!Number.isSafeInteger(event.checkVersion) || !await storage.notificationDelivery.linked(channelId, event.checkId, event.checkVersion))) return 'unavailable'
    if (channel.channel_type === 'email') {
      if (!channel.recipient_id || !channel.email_fingerprint) return 'unavailable'
      const active = await storage.notificationDelivery.active(channelId, version, requireEnabled, 'email')
      if (!active) return 'unavailable'
      if (!event.checkId) {
        // A channel may be changed or deleted while the destination fingerprint
        // is being computed. Recheck after that work, just before sending.
        const result = await sendApprovedEmail(env,channel.recipient_id,channel.email_fingerprint,null,async () => storage.notificationDelivery.active(channelId, version, requireEnabled, 'email'))
        return result === 'deferred' ? 'unavailable' : result
      }
      if (!event.status || !Number.isSafeInteger(event.scheduledAt) || !event.deliveryId || !event.leaseToken) return 'unavailable'
      const monitor = await storage.notificationDelivery.monitorName(channelId, event, Date.now())
      if (!monitor) return 'deferred'
      return sendApprovedEmail(env,channel.recipient_id,channel.email_fingerprint,{monitorName:monitor,status:event.status,scheduledAt:event.scheduledAt!},async () => {
        const checkedAt = Date.now()
        const lease = await storage.notificationDelivery.emailLease(channelId, version, event, checkedAt)
        const readyAt = Date.now()
        // Email sends have no timeout or idempotency key. An expired claim is failed,
        // never retried, even if the provider is still processing the original send.
        return !!lease && lease.leaseUntil>readyAt+5_000 && (lease.maintenanceExempt!==0 || readyAt-lease.createdAt<3_600_000) && (lease.nextMaintenance===null || lease.nextMaintenance>readyAt)
      })
    }
    const endpoint = channelEndpoints(env.CHANNEL_ENDPOINTS).get(channel.endpoint_id)
    if (!endpoint || await endpointFingerprint(endpoint) !== channel.endpoint_fingerprint) return 'unavailable'
    const credential = await storage.credentials.channel(env.VAULT_ENCRYPTION_KEY,channel.id,channel.version)
    if (!credential || credential.value.length>4096 || !/^[A-Za-z0-9._~+/-]+=*$/.test(credential.value)) return 'unavailable'
    const active = await storage.notificationDelivery.active(channelId, version, requireEnabled, 'webhook')
    if (!active || (event.checkId && !await storage.notificationDelivery.linked(channelId, event.checkId, event.checkVersion))) return 'unavailable'

    // Recheck immediately before the network call; a window may start after the job was claimed.
    if (event.deliveryId) {
      const checkedAt=Date.now()
      const lease=await storage.notificationDelivery.webhookLease(channelId, version, event, credential, checkedAt)
      const readyAt=Date.now()
      if (!lease || lease.leaseUntil<=readyAt+5_000 || (!lease.maintenanceExempt && readyAt-lease.createdAt>=3_600_000) || (lease.nextMaintenance!==null && lease.nextMaintenance<=readyAt)) return 'deferred'
    }
    if (!event.deliveryId && !await storage.notificationDelivery.credentialCurrent(channelId, version, credential)) return 'unavailable'
    const init: RequestInit = { method:'POST', redirect:'manual', signal:AbortSignal.timeout(5000), headers:{'Content-Type':'application/json', 'Authorization':`Bearer ${credential.value}`, ...(event.deliveryId ? {'Idempotency-Key':event.deliveryId} : {})}, body:JSON.stringify({event: event.checkId ? 'monitor_status' : 'test', ...(event.checkId ? {checkId:event.checkId,status:event.status,scheduledAt:event.scheduledAt} : {})}) }
    let response: Response
    if (endpoint.binding) {
      const binding = env[endpoint.binding]
      if (!binding || typeof binding !== 'object' || !('fetch' in binding) || typeof binding.fetch !== 'function') return 'unavailable'
      response = await binding.fetch(endpoint.url,init) as Response
    } else response = await fetch(endpoint.url,init)
    const success = response.status >= 200 && response.status < 300
    void response.body?.cancel().catch(() => {})
    return success ? 'sent' : 'delivery_failed'
  } catch { return 'delivery_failed' }
}

/** Bounded leases and retries; duplicate delivery is possible if a worker stops after the receiver accepts. */
export async function flushChannelDeliveries(env: ChannelEnvironment): Promise<void> {
  if (env.CHANNELS_READY !== 'true' || (!env.CHANNEL_ENDPOINTS && !emailReady(env))) return
  const storage = resolveStorage(env)
  let jobs: NotificationJob[]
  try { jobs = await storage.notificationJobs.due(Date.now(), emailReady(env)) } catch { return }
  for (const job of jobs) {
    if (job.channel_type === 'email' && !emailReady(env)) continue
    const lease = crypto.randomUUID(), claimedAt = Date.now()
    if (!await storage.notificationJobs.claim(job, lease, claimedAt)) continue
    let result = await sendChannel(env,job.channel_id,job.channel_version,{checkId:job.check_id,checkVersion:job.check_version,status:job.status,scheduledAt:job.scheduled_at,deliveryId:job.id,leaseToken:lease},true)
    if (result === 'unavailable' && await storage.notificationJobs.renamed(job, lease)) result = 'deferred'
    if (result === 'unavailable' && await storage.notificationJobs.blocked(job, lease, Date.now())) result = 'deferred'
    await storage.notificationJobs.finish(job, lease, result, Date.now())
  }
}
