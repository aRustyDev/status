import { channelEndpoints } from './channels-runtime'
import { endpointFingerprint } from './endpoint-config'
import { vaultKeyReadyFor } from './vault'
import { resolveStorage } from './storage/config'
import type { HistoryKind, HistoryRow } from './storage/contract'

type HistoryEnvironment = { DB: D1Database; CHANNELS_READY?: string; CHANNEL_ENDPOINTS?: string; VAULT_ENCRYPTION_KEY?: string }
type Actor = { id: string; email: string; version: number }
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })

async function cleanRow(row: HistoryRow, env: HistoryEnvironment): Promise<HistoryRow> {
  if ('errorCode' in row && row.errorCode !== 'delivery_failed' && row.errorCode !== 'unavailable') row.errorCode = null
  if ('canRetry' in row) {
    row.canRetry = Boolean(row.canRetry) && env.CHANNELS_READY === 'true' && await vaultKeyReadyFor(resolveStorage(env).vault, env.VAULT_ENCRYPTION_KEY)
    if (row.canRetry) {
      const channel = await resolveStorage(env).history.endpointForChannel(row.channelId)
      const endpoint = channel && channelEndpoints(env.CHANNEL_ENDPOINTS).get(channel.endpointId)
      row.canRetry = Boolean(endpoint && await endpointFingerprint(endpoint) === channel?.fingerprint)
    }
  }
  return row
}

export async function deliveryHistoryApi(request: Request, env: HistoryEnvironment, actor: Actor, route: string): Promise<Response> {
  const match = /^\/admin\/delivery-history\/(notifications|actions)(?:\/([^/]+))?(?:\/(retry))?$/.exec(route)
  if (!match) return json({ error: 'Not found' }, 404)
  const [, kind, rawId, retry] = match
  let id: string | undefined
  try { id = rawId ? decodeURIComponent(rawId) : undefined } catch { return json({ error: 'Invalid ID' }, 400) }
  if (id && id.length > 160) return json({ error: 'Invalid ID' }, 400)
  const storage = resolveStorage(env)
  const historyKind: HistoryKind = kind === 'notifications' ? 'notifications' : 'actions'
  if (id && retry && kind === 'notifications' && request.method === 'POST') return retryNotification(env, actor, id)
  if (retry || request.method !== 'GET') return json({ error: 'Not found' }, 404)
  if (id) {
    const row = await storage.history.item(historyKind,id)
    if (!row) return json({ error: 'Not found' }, 404)
    const attempts = kind === 'notifications' ? await storage.history.attempts(id) : []
    if (row.event === 'test') attempts.push({attemptNumber:1, completedAt:row.createdAt, result:row.errorCode ?? 'sent'})
    return json({ ...await cleanRow(row, env), attempts })
  }
  const params = new URL(request.url).searchParams
  const page = Number(params.get('page') ?? '1'), limit = Number(params.get('limit') ?? '20')
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return json({ error: 'Invalid pagination' }, 400)
  const fields = kind === 'notifications' ? ['state', 'channelId', 'event'] : ['state', 'actionId']
  const filters: Record<string,string> = {}
  for (const field of fields) {
    const value = params.get(field === 'state' ? 'status' : field)
    if (value) {
      if (value.length > 160) return json({ error: 'Invalid filter' }, 400)
      filters[field] = value
    }
  }
  const result = await storage.history.page(historyKind,filters,limit,(page-1)*limit)
  return json({ items: await Promise.all(result.items.map(row => cleanRow(row, env))), total:result.total, page, pages: Math.max(1, Math.ceil(result.total / limit)), filters:result.filters })
}

async function retryNotification(env: HistoryEnvironment, actor: Actor, id: string): Promise<Response> {
  const storage = resolveStorage(env)
  if (env.CHANNELS_READY !== 'true' || !await vaultKeyReadyFor(storage.vault, env.VAULT_ENCRYPTION_KEY)) return json({error:'Notification delivery is unavailable'}, 503)
  const channel = await storage.history.endpointForDelivery(id)
  const endpoint = channel && channelEndpoints(env.CHANNEL_ENDPOINTS).get(channel.endpointId)
  if (!endpoint || !channel || await endpointFingerprint(endpoint) !== channel.fingerprint) return json({error:'Delivery is no longer eligible for retry'}, 409)
  if (!await storage.history.retry(id,actor,channel,Date.now())) return json({error:'Delivery is no longer eligible for retry'},409)
  return json({ok:true})
}
