import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose'
import { flushSubscriberDeliveries } from './subscriber-delivery'
import { endpointFingerprint, parseEndpoints, type Endpoint } from './endpoint-config'
import { getGatusSnapshot, type GatusBinding, type GatusCatalogEntry } from './gatus'
import { parsePersistedHttpConfig, parseVaultHttpAuth, requestAllowedForEndpoint } from '../../probe/src/http-monitor'
import { ProbeTestTimeout, requestProbeTest } from './probe-test'
import { getSystemHealthReport } from './system-health'
import { vaultApiForStorage, vaultKeyReadyFor, VaultError } from './vault'
import { channelApi, ChannelError } from './channels'
import { deliveryHistoryApi } from './delivery-history'
import { channelEndpoints, type ChannelEnvironment } from './channels-runtime'
import { emailChannelFingerprint, emailDestinations, emailReady, type EmailChannelEnv } from './email-channel'
import { actionApi, ActionError } from './actions'
import { actionEndpoints, type ActionEnvironment } from './actions-runtime'
import { subscriberApi, SubscriberError, subscriberEmailReady, subscriberScope } from './subscribers'
import { checkFallback, FallbackConflictError, getFallback, publishFallback, saveFallback } from './static-fallback'
import { boundedBody, receiptContext, ReceiptError, type Receipt, type ReceiptContext } from './idempotency'
import { resolveStorage, StorageConfigurationError } from './storage/config'
import type { ApplicationStorage, AuditQuery, MonitorMutation, Role, StoredCheck, User } from './storage/contract'

interface Env extends EmailChannelEnv {
  SUBSCRIBERS_READY?: string
  PREVIEW_SUBSCRIBER_SCOPE?: string
  PREVIEW_SUBSCRIBER_REQUIRED?: string
  PREVIEW_BRANCH_DELIVERY_CONTEXT?: string
  SUBSCRIBER_EMAIL_READY?: string
  SUBSCRIBER_EMAIL_FROM?: string
  SUBSCRIBER_EMAIL_DESTINATIONS?: string
  SUBSCRIBER_EMAIL?: SendEmail
  SUBSCRIBER_PUBLIC_URL?: string
  DB: D1Database
  STATUS_STORAGE_BACKEND?: string
  VAULT_ENCRYPTION_KEY?: string
  MONITOR_AUTH_READY?: string
  MONITOR_OAUTH2_READY?: string
  MONITOR_CAS_READY?: string
  MONITOR_REQUEST_READY?: string
  CHANNEL_ENDPOINTS?: string
  CHANNELS_READY?: string
  ACTION_ENDPOINTS?: string
  ACTIONS_READY?: string
  ASSETS: Fetcher
  PROBE?: Fetcher
  MONITOR_MODAL?: string
  ACCESS_TEAM_DOMAIN: string
  ACCESS_AUD: string
  PREVIEW_BROWSER_CLIENT_ID?: string
  PREVIEW_BROWSER_ORIGIN?: string
  DEPLOYMENT_ENVIRONMENT?: string
  ENDPOINTS: string
  OAUTH2_PROVIDERS?: string
  GATUS?: GatusBinding
  GATUS_REQUIRED?: string
  BACKUPS?: Fetcher
  BACKUPS_READY?: string
  FALLBACK_BUCKET?: R2Bucket
  FALLBACK_READY?: string
}

async function subscriberDeliveryReady(env: Env): Promise<boolean> {
  if (env.SUBSCRIBERS_READY !== 'true' || !subscriberEmailReady(env)) return false
  const scope = subscriberScope(env)
  const settings = scope
    ? await env.DB.prepare("SELECT 1 FROM preview_subscription_settings WHERE scope=? AND enabled=1 AND allow_email=1 AND json_array_length(allowed_events)>0").bind(scope).first()
    : await env.DB.prepare("SELECT 1 FROM subscription_settings WHERE id=1 AND enabled=1 AND allow_email=1 AND json_array_length(allowed_events)>0").first()
  return !!settings
}

async function requireSubscriberDelivery(env: Env, requested: unknown): Promise<void> {
  if (requested !== undefined && typeof requested !== 'boolean') throw new HttpError(400, 'Invalid subscriber notification setting')
  if (requested === true && !await subscriberDeliveryReady(env)) throw new HttpError(503, 'Subscriber delivery is unavailable')
}

async function notificationsReady(env: Env): Promise<boolean> {
  return env.CHANNELS_READY === 'true' && (emailReady(env) || (channelEndpoints(env.CHANNEL_ENDPOINTS).size > 0 && await vaultKeyReadyFor(resolveStorage(env).vault, env.VAULT_ENCRYPTION_KEY)))
}

type Json = Record<string, unknown>

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
const roles: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 }
const incidentStatuses = ['investigating', 'identified', 'monitoring', 'resolved']
const impacts = ['minor', 'major', 'critical']
const healthStatuses = ['operational', 'degraded', 'down']
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })
const bad = (message: string): never => { throw new HttpError(400, message) }
const id = () => crypto.randomUUID()
function serializeAdvancedConfig(env: Env, value: unknown, endpointId: string, expectedStatus: number): string | null {
  if (value === null) return null
  const config = parsePersistedHttpConfig(value, endpointId, 'validation', expectedStatus)
  if (!config) return bad('Invalid advanced check settings')
  const endpoint = parseEndpoints(env.ENDPOINTS, env.OAUTH2_PROVIDERS).get(endpointId)
  if (!endpoint || !requestAllowedForEndpoint(config, endpoint)) return bad('Request settings are not approved for this destination')
  if ((config.headers || config.body !== undefined || config.vaultHeaders || config.method?.toUpperCase() === 'POST') && env.MONITOR_REQUEST_READY !== 'true') throw new HttpError(503, 'Monitor request settings are unavailable')
  const serialized = JSON.stringify(value)
  if (serialized.length > 32_000) return bad('Invalid advanced check settings')
  return serialized
}
/** Only administrators can attach an existing user/password secret to an HTTPS check. */
async function validateMonitorAuth(env: Env, value: unknown, endpointId: string): Promise<void> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const config = value as Record<string, unknown>
  const vaultHeaders = config.vaultHeaders as Record<string, { vaultId: number; secretId: number }> | undefined
  if (vaultHeaders && Object.keys(vaultHeaders).length) {
    if (env.MONITOR_AUTH_READY !== 'true') throw new HttpError(503, 'Monitor credentials are unavailable')
    for (const ref of Object.values(vaultHeaders)) {
      if (!await resolveStorage(env).auxiliary.secretExists(ref.vaultId, ref.secretId, 'value')) return bad('Select an available Secure Value secret')
    }
  }
  const auth = config.auth
  if (auth === undefined) return
  const parsed = parseVaultHttpAuth(auth)
  if (!parsed) return bad('Invalid monitor authentication')
  if (env.MONITOR_AUTH_READY !== 'true') throw new HttpError(503, 'Monitor authentication is unavailable')
  const endpoint = parseEndpoints(env.ENDPOINTS, env.OAUTH2_PROVIDERS).get(endpointId)
  if (!endpoint || new URL(endpoint.url).protocol !== 'https:') return bad('Monitor authentication requires an approved HTTPS destination')
  if (parsed.type !== 'basic') {
    if ((parsed.type === 'oauth2' ? env.MONITOR_OAUTH2_READY : env.MONITOR_CAS_READY) !== 'true') throw new HttpError(503, 'Authentication mode is unavailable')
    const providerId = parsed.type === 'oauth2' ? parsed.oauth2.providerId : parsed.cas.providerId
    if (endpoint.authProviders?.[parsed.type]?.id !== providerId) return bad('Select an approved authentication provider')
  }
  const ref = parsed.type === 'basic' ? parsed.basic.vault : parsed.type === 'oauth2' ? parsed.oauth2.vault : parsed.cas.vault
  if (!await resolveStorage(env).auxiliary.secretExists(ref.vaultId, ref.secretId, 'userpass')) return bad('Select an available user/password secret')
}
// Reuse jose's issuer-scoped JWKS cache across requests in this isolate. The
// resolver retains jose's freshness and key-rotation behavior; it never stores
// request identities or tokens.
const accessKeySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

function accessKeySet(issuer: string): ReturnType<typeof createRemoteJWKSet> {
  let keys = accessKeySets.get(issuer)
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))
    accessKeySets.set(issuer, keys)
  }
  return keys
}

function string(value: unknown, field: string, max = 4000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) return bad(`Invalid ${field}`)
  return value.trim()
}
function choice(value: unknown, field: string, options: string[]): string {
  if (typeof value !== 'string' || !options.includes(value)) return bad(`Invalid ${field}`)
  return value
}
function version(body: Json): number {
  if (!Number.isSafeInteger(body.version) || Number(body.version) < 1) return bad('Invalid version')
  return Number(body.version)
}
function timestamp(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) return bad(`Invalid ${field}`)
  return Number(value)
}
function componentIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 100 || value.some(item => typeof item !== 'string' || !item)) return bad('Invalid componentIds')
  return [...new Set(value as string[])]
}
async function parseBody(request: Request): Promise<Json> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'Expected application/json')
  const raw = await boundedBody(request, false)
  if (raw.length > 64_000) throw new HttpError(413, 'Request body too large')
  let body: unknown
  try { body = JSON.parse(raw) } catch { return bad('Invalid JSON') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('Expected a JSON object')
  return body as Json
}

// Stable key order makes a reordered, otherwise unchanged config a no-op.
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson((value as Json)[key])}`).join(',')}}`
  return JSON.stringify(value)
}
/** Compare a saved check with a test draft using the probe's effective defaults. */
function effectiveTestConfig(value: Json): Json {
  return { ...value, method: typeof value.method === 'string' ? value.method.toUpperCase() : 'GET', timeoutMs: value.timeoutMs ?? 10_000, attempts: value.attempts ?? 1 }
}
type AccessIdentity = Pick<User, 'issuer' | 'subject' | 'email'> & { previewBrowser?: true }

async function accessIdentity(request: Request, env: Env): Promise<AccessIdentity> {
  const token = request.headers.get('Cf-Access-Jwt-Assertion')
  if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) throw new HttpError(401, 'Access authentication required')
  const issuer = `https://${env.ACCESS_TEAM_DOMAIN.replace(/^https?:\/\//, '').replace(/\/$/, '')}`
  let payload: JWTPayload
  try {
    const verified = await jwtVerify(token, accessKeySet(issuer), { issuer, audience: env.ACCESS_AUD, algorithms: ['RS256'], requiredClaims: ['exp'] })
    payload = verified.payload
  } catch { throw new HttpError(401, 'Invalid Access identity') }
  if (payload.common_name !== undefined) {
    const url = new URL(request.url)
    if (env.DEPLOYMENT_ENVIRONMENT !== 'staging' || !env.PREVIEW_BROWSER_CLIENT_ID || payload.common_name !== env.PREVIEW_BROWSER_CLIENT_ID ||
        payload.type !== 'app' || url.protocol !== 'https:' || url.origin !== env.PREVIEW_BROWSER_ORIGIN) {
      throw new HttpError(401, 'Invalid Access identity')
    }
    // A gateway identity subrequest is a GET even when the original request would mutate.
    const originalMethod = request.headers.get('X-Status-Identity-Method') ?? request.method
    if (!['GET', 'HEAD'].includes(request.method) || !['GET', 'HEAD'].includes(originalMethod)) {
      throw new HttpError(403, 'Preview browser is read-only')
    }
    return { issuer, subject: payload.common_name, email: 'preview-browser@automation.invalid', previewBrowser: true }
  }
  if (typeof payload.sub !== 'string' || typeof payload.email !== 'string' || !payload.email) throw new HttpError(401, 'Invalid Access identity')
  return { issuer, subject: payload.sub, email: payload.email }
}
async function authenticate(request: Request, env: Env): Promise<User> {
  const identity = await accessIdentity(request, env)
  if (identity.previewBrowser) return { ...identity, id: 'preview-browser', role: 'viewer', version: 1 }
  return resolveStorage(env).identities.findOrCreateIdentity(identity, id())
}
function requireRole(user: User, role: Role) {
  if (roles[user.role] < roles[role]) throw new HttpError(403, 'Insufficient role')
}
// Audit output is deliberately an allowlist: older records may contain arbitrary
// user-supplied text or credentials, and new records must not persist them.
function safeAuditDetails(input: unknown): Json {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const value = input as Json
  const result: Json = {}
  const enums: Record<string, string[]> = { status: [...healthStatuses, ...incidentStatuses], impact: impacts, role: ['viewer', 'operator', 'admin'] }
  for (const [key, choices] of Object.entries(enums)) if (typeof value[key] === 'string' && choices.includes(value[key] as string)) result[key] = value[key]
  for (const key of ['position', 'version', 'startsAt', 'endsAt', 'intervalMinutes', 'expectedStatus']) {
    if (Number.isSafeInteger(value[key]) && Number(value[key]) >= 0) result[key] = value[key]
  }
  // Only retain a validated monitor UUID, never an arbitrary user-supplied string.
  if (typeof value.componentId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.componentId)) result.componentId = value.componentId
  if (typeof value.enabled === 'boolean') result.enabled = value.enabled
  return result
}
function parsedAuditDetails(value: unknown): Json {
  try { return safeAuditDetails(JSON.parse(String(value))) } catch { return {} }
}
async function auditPage(storage: ApplicationStorage, request: Request, previewScope: string | null): Promise<Response> {
  const params = new URL(request.url).searchParams
  const number = (key: string, fallback: number, min: number, max: number) => {
    const raw = params.get(key)
    if (raw === null) return fallback
    if (!/^\d+$/.test(raw)) return bad(`Invalid ${key}`)
    const result = Number(raw)
    if (!Number.isSafeInteger(result) || result < min || result > max) return bad(`Invalid ${key}`)
    return result
  }
  const page = number('page', 1, 1, 1000000), limit = number('limit', 50, 1, 100)
  const from = number('from', 0, 0, Number.MAX_SAFE_INTEGER), to = number('to', Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER)
  if (from > to) return bad('Invalid date range')
  const query: AuditQuery = { page, limit, from, to }
  for (const key of ['userEmail', 'entityType', 'action'] as const) {
    const value = params.get(key)
    if (value === null || value === '') continue
    if (value.length > 200) return bad(`Invalid ${key}`)
    query[key] = value
  }
  const { entries, total } = await storage.records.auditPage(query, previewScope)
  return json({ entries: entries.map(({ details, previewScope: scope, ...row }) => ({ ...row, entityName: row.entityId, diff: { ...parsedAuditDetails(details), ...(scope && /^[0-9a-f]{64}$/.test(scope) ? { previewScope: scope } : {}) } })), total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) })
}
async function replayReceipt(storage: ApplicationStorage, ctx: ReceiptContext, row: Receipt): Promise<Response> {
  const body = ctx.body, id = row.result_id, version = row.result_version
  const path = ctx.path.replace(/^\/api\/v1\/bsp\//, '/api/v1/')
  if ((ctx.method === 'POST' && path === '/api/v1/admin/monitors') || (ctx.method === 'PATCH' && /^\/api\/v1\/admin\/monitors\/[^/]+$/.test(path))) return json({ id: row.result_alias, version }, row.status)
  if (ctx.method === 'POST' && path === '/api/v1/admin/components') return json({ id, name: string(body.name, 'name', 200), position: body.position ?? 0, manualStatus: body.manualStatus ?? 'operational', version }, row.status)
  if (ctx.method === 'PATCH' && /^\/api\/v1\/admin\/components\/[^/]+$/.test(path)) return json({ id, name: string(body.name, 'name', 200), manualStatus: body.manualStatus, position: body.position, version }, row.status)
  if (ctx.method === 'POST' && path === '/api/v1/admin/incidents') {
    if (ctx.path.startsWith('/api/v1/bsp/')) return json({ id: row.result_alias, version }, row.status)
    return json({ id, title: string(body.title, 'title', 200), impact: body.impact ?? 'minor', status: 'investigating', draft: true, componentIds: componentIds(body.componentIds ?? []), version }, row.status)
  }
  if (ctx.method === 'POST' && path === '/api/v1/admin/maintenance') {
    let ids = componentIds(body.componentIds ?? [])
    if (ctx.path.startsWith('/api/v1/bsp/') && Array.isArray(body.monitorIds)) {
      const aliases = [...new Set(body.monitorIds.map(Number))]
      const rows = await storage.records.componentAliases(aliases)
      const byAlias = new Map(rows.map(item => [item.alias, item.entity_id]))
      ids = aliases.map(alias => byAlias.get(alias)!).filter(Boolean)
    }
    return json({ id, name: string(body.name, 'name', 200), description: body.description ? string(body.description, 'description') : '', startsAt: body.startsAt, endsAt: body.endsAt, componentIds: ids, version }, row.status)
  }
  if (ctx.method === 'PATCH' && /^\/api\/v1\/admin\/users\/[^/]+$/.test(path)) return json({ id, role: body.role, version }, row.status)
  return json({ id, version }, row.status)
}

async function listComponents(storage: ApplicationStorage, incidents: Json[], maintenance: Json[], env: Env): Promise<Json[]> {
  const rows = await storage.records.components()
  const sourceRows = rows.filter(row => row.source_id != null)
  if (env.GATUS_REQUIRED !== undefined && !['true', 'false'].includes(env.GATUS_REQUIRED)) throw new HttpError(503, 'Invalid Gatus configuration')
  if ((env.GATUS || env.GATUS_REQUIRED === 'true') && !sourceRows.length) throw new HttpError(503, 'Gatus catalog is not configured')
  const catalog: GatusCatalogEntry[] = sourceRows.map(row => ({
    kind: row.source_kind as 'endpoint' | 'suite', key: String(row.source_key), name: String(row.source_name),
    group: String(row.source_group), staleAfterSeconds: Number(row.stale_after_seconds), advisory: Boolean(row.advisory),
  }))
  const gatus = env.GATUS && catalog.length ? await getGatusSnapshot(env.GATUS, catalog) : undefined
  if (sourceRows.length && (!env.GATUS || !gatus?.available)) console.error(JSON.stringify({ event: 'gatus_snapshot_unavailable' }))
  const gatusById = new Map(gatus?.monitors.map(monitor => [monitor.sourceId, monitor]) ?? [])
  const configured = parseEndpoints(env.ENDPOINTS, env.OAUTH2_PROVIDERS)
  const fingerprints = new Map(await Promise.all([...configured].map(async ([id, endpoint]) => [id, await endpointFingerprint(endpoint)] as const)))
  const severity: Record<string, number> = { operational: 0, unknown: 1, affected: 1.5, degraded: 2, down: 3 }
  return rows.map(row => {
    let state = String(row.manual_status)
    let checkStatus: string | null = null
    const isGatus = row.source_id != null
    const source = isGatus ? gatusById.get(String(row.source_id)) : undefined
    if (isGatus) {
      checkStatus = source?.health === 'up' ? 'operational' : source?.health === 'down' ? 'down' : source?.health === 'degraded' ? 'degraded' : 'unknown'
      if (severity[checkStatus] > severity[state]) state = checkStatus
    }
    const matches = Boolean(row.registered_fingerprint) && fingerprints.get(String(row.endpoint_id)) === row.registered_fingerprint
    if (row.check_enabled) {
      const stale = !matches || !row.last_result_at || Date.now() - Number(row.last_result_at) > Number(row.interval_minutes) * 180_000
      const effective = row.last_effective_scheduled_at != null && row.last_effective_scheduled_at === row.last_scheduled_at ? row.last_effective_status ?? row.last_status : row.last_status
      checkStatus = stale ? 'unknown' : row.dependency_affected && row.dependency_scheduled_at === row.last_scheduled_at ? 'affected' : effective === 'up' ? 'operational' : effective === 'degraded' ? 'degraded' : 'down'
      if (severity[checkStatus] > severity[state]) state = checkStatus
    }
    for (const incident of incidents) {
      if (incident.status === 'resolved' || ((incident.componentIds as string[]).length > 0 && !(incident.componentIds as string[]).includes(String(row.id)))) continue
      const impact = incident.impact === 'minor' ? 'degraded' : 'down'
      if (severity[impact] > severity[state]) state = impact
    }
    const underMaintenance = maintenance.some(window => window.state === 'active' && (!(window.componentIds as string[]).length || (window.componentIds as string[]).includes(String(row.id))))
    return { id: row.id, name: row.name, position: row.position, manualStatus: row.manual_status, tags: isGatus ? [] : JSON.parse(String(row.tags)), status: state, checkStatus, lastCheckedAt: isGatus ? source?.lastCheckedAt ?? null : matches ? row.last_result_at ?? null : null, underMaintenance, version: row.version, ...(checkStatus === 'affected' ? { dependencyCauses: JSON.parse(String(row.dependency_causes)) } : {}), ...(isGatus ? { source: 'gatus', group: row.source_group } : {}) }
  })
}

function serializeMonitorTags(value: unknown): string {
  if (!Array.isArray(value) || value.length > 20) return bad('Invalid tags')
  const labels = new Set<string>()
  const tags = value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return bad('Invalid tag')
    const tag = item as Json
    if (typeof tag.label !== 'string' || !tag.label.trim() || tag.label.trim().length > 40 ||
      typeof tag.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(tag.color)) return bad('Invalid tag')
    const label = tag.label.trim()
    if (labels.has(label)) return bad('Duplicate tag')
    labels.add(label)
    return { label, color: tag.color }
  })
  return JSON.stringify(tags)
}

function approvedEndpoints(env: Env): Endpoint[] {
  try {
    return [...parseEndpoints(env.ENDPOINTS, env.OAUTH2_PROVIDERS).values()]
  } catch { throw new Error('Invalid ENDPOINTS configuration') }
}

async function api(request: Request, env: Env, user: User, path: string, receipt: ReceiptContext | null = null): Promise<Response> {
  const method = request.method
  const storage = resolveStorage(env)
  if (path === '/api/v1/auth/me' && method === 'GET') return json({ id: user.id, email: user.email, role: user.role, version: user.version, serverTime: Date.now() })
  if (path.startsWith('/api/v1/public/') && method === 'GET') {
    if (path === '/api/v1/public/incidents') return json(await storage.records.incidents(false))
    if (path === '/api/v1/public/maintenances') return json(await storage.records.maintenance(false, Date.now()))
    if (path === '/api/v1/public/status') {
      const [incidents, maintenance] = await Promise.all([storage.records.incidents(false), storage.records.maintenance(false, Date.now())])
      return json({ components: await listComponents(storage, incidents, maintenance, env), activeIncidents: incidents.filter(i => i.status !== 'resolved'), activeMaintenanceWindows: maintenance.filter(m => m.state === 'active') })
    }
  }
  if (!path.startsWith('/api/v1/admin/')) throw new HttpError(404, 'Not found')
  const parts = path.slice('/api/v1/admin/'.length).split('/')
  const [resource, recordId, action] = parts
  if (parts.length > 3) throw new HttpError(404, 'Not found')
  requireRole(user, resource === 'users' || resource === 'audit' || resource === 'checks' || resource === 'endpoints' ? 'admin' : 'operator')
  if (method === 'GET') {
    if (resource === 'incidents' && !recordId) return json(await storage.records.incidents(true))
    if (resource === 'maintenance' && !recordId) return json(await storage.records.maintenance(true, Date.now()))
    if (resource === 'components' && !recordId) return json(await listComponents(storage, await storage.records.incidents(false), await storage.records.maintenance(false, Date.now()), env))
    if (resource === 'users' && !recordId) return json(await storage.identities.list())
    if (resource === 'audit' && !recordId) {
      const rows = await storage.records.recentAudit(subscriberScope(env))
      return json(rows.map(({ userEmail, timestamp, details, previewScope, ...row }) => ({ ...row, actorEmail: userEmail, createdAt: timestamp, details: JSON.stringify(parsedAuditDetails(details)), ...(previewScope && /^[0-9a-f]{64}$/.test(previewScope) ? { previewScope } : {}) })))
    }
    if (resource === 'checks' && !recordId) {
      const checks = await storage.monitors.list()
      return json(checks.map(check => {
        if (check.advancedConfig === null) return check
        try {
          const advanced = JSON.parse(String(check.advancedConfig)) as unknown
          return parsePersistedHttpConfig(advanced, String(check.endpointId), 'validation', Number(check.expectedStatus))
            ? { ...check, advancedConfig: advanced }
            : { ...check, advancedConfig: null, advancedConfigInvalid: true }
        } catch { return { ...check, advancedConfig: null, advancedConfigInvalid: true } }
      }))
    }
    if (resource === 'endpoints' && !recordId) return json(approvedEndpoints(env).map(endpoint => ({ id: endpoint.id, name: endpoint.name, ...(env.MONITOR_REQUEST_READY === 'true' && endpoint.requestPolicy ? { requestPolicy: endpoint.requestPolicy } : {}), ...(endpoint.authProviders ? { authProviders: Object.fromEntries(Object.entries(endpoint.authProviders).filter(([mode]) => (mode === 'oauth2' ? env.MONITOR_OAUTH2_READY : env.MONITOR_CAS_READY) === 'true').map(([mode, provider]) => [mode, { id: provider.id, name: provider.name }])) } : {}) })))
    throw new HttpError(404, 'Not found')
  }
  if (resource === 'components' && recordId && method !== 'GET' && await storage.monitors.isGatusComponent(recordId)) throw new HttpError(403, 'Gatus-managed component is read-only')
  const body = await parseBody(request)
  const now = Date.now()
  if (resource === 'components') {
    if (method === 'POST' && !recordId) {
      const componentId = id()
      const name = string(body.name, 'name', 200)
      const status = choice(body.manualStatus ?? 'operational', 'manualStatus', healthStatuses)
      const position = body.position === undefined ? 0 : timestamp(body.position, 'position')
      const replay = await storage.components.create({ id: componentId, name, position, status, now, actorEmail: user.email, receipt })
      if (replay) return replayReceipt(storage, receipt!, replay)
      return json({ id: componentId, name, position, manualStatus: status, version: 1 }, 201)
    }
    if (method === 'PATCH' && recordId && !action) {
      if (receipt && (!Object.hasOwn(body, 'name') || !Object.hasOwn(body, 'manualStatus') || !Object.hasOwn(body, 'position'))) return bad('Idempotent component edits require all component fields')
      const current = await storage.components.get(recordId)
      if (!current) throw new HttpError(404, 'Component not found')
      const name = body.name === undefined ? current.name : string(body.name, 'name', 200)
      const status = body.manualStatus === undefined ? current.status : choice(body.manualStatus, 'manualStatus', healthStatuses)
      const position = body.position === undefined ? current.position : timestamp(body.position, 'position')
      const replay = await storage.components.update({ id: recordId, name, status, position, version: version(body), now, actorEmail: user.email, receipt })
      if (replay) return replayReceipt(storage, receipt!, replay)
      return json({ id:recordId,name,manualStatus:status,position,version:Number(body.version)+1 })
    }
  }
  if (resource === 'incidents') {
    if (method === 'POST' && !recordId) {
      const incidentId = id()
      const title = string(body.title, 'title', 200)
      const impact = choice(body.impact ?? 'minor', 'impact', impacts)
      const message = string(body.body, 'body')
      const ids = componentIds(body.componentIds ?? [])
      if (!await storage.records.componentsExist(ids)) bad('Unknown component')
      const replay = await storage.records.createIncident({ id: incidentId, title, impact, status: 'investigating', draft: true, body: message, componentIds: ids, now, actorEmail: user.email, receipt, includeAlias: false, previewScope: subscriberScope(env) })
      if (replay) return replayReceipt(storage, receipt!, replay)
      return json({ id:incidentId,title,impact,status:'investigating',draft:true,componentIds:ids,version:1 },201)
    }
    if (recordId && (method === 'PATCH' || method === 'POST')) {
      const current = await storage.records.getIncident(recordId)
      if (!current) throw new HttpError(404,'Incident not found')
      let { title, impact, status, draft, resolvedAt } = current
      let ids: string[] | undefined
      let openingBody: string | undefined
      let updateBody: string | undefined
      let event: 'update' | 'publish' | 'timeline_update' = 'update'
      if (method === 'POST' && action === 'publish') {
        if (!draft) throw new HttpError(409,'Incident already published')
        draft = 0
        event = 'publish'
      } else if (method === 'POST' && action === 'updates') {
        updateBody = string(body.body,'body')
        status = choice(body.status,'status',incidentStatuses)
        resolvedAt = status === 'resolved' ? now : null
        event = 'timeline_update'
      } else if (method === 'PATCH' && !action) {
        if (body.title !== undefined) title = string(body.title,'title',200)
        if (body.impact !== undefined) impact = choice(body.impact,'impact',impacts)
        if (body.body !== undefined) {
          if (!draft) throw new HttpError(409, 'Only draft opening messages can be edited')
          openingBody = string(body.body, 'body')
        }
        if (body.componentIds !== undefined) {
          ids = componentIds(body.componentIds)
          if (!await storage.records.componentsExist(ids)) bad('Unknown component')
        }
      } else throw new HttpError(404,'Not found')
      if (!draft && (event === 'publish' || event === 'timeline_update')) await requireSubscriberDelivery(env, body.notifySubscribers)
      const subscriberNotification = env.SUBSCRIBERS_READY === 'true' && subscriberEmailReady(env) && body.notifySubscribers === true && !draft && (event === 'publish' || event === 'timeline_update')
        ? { eventType: event === 'publish' ? (status === 'resolved' ? 'incident.resolved' : 'incident.created') : (status === 'resolved' ? 'incident.resolved' : 'incident.updated') }
        : undefined
      const replay = await storage.records.updateIncident({
        id: recordId, title, impact, status, draft, resolvedAt, now, actorEmail: user.email,
        version: version(body), receipt, event, componentIds: ids, openingBody, updateBody, previewScope: subscriberScope(env), subscriberNotification,
      })
      if (replay) return replayReceipt(storage, receipt!, replay)
      return json({id:recordId,version:Number(body.version)+1})
    }
  }
  if (resource === 'maintenance') {
    if (method === 'POST' && !recordId) {
      const maintenanceId = id()
      await requireSubscriberDelivery(env, body.notifySubscribers)
      const name = string(body.name,'name',200)
      const description = body.description === undefined || body.description === '' ? '' : string(body.description,'description')
      const starts = timestamp(body.startsAt,'startsAt'), ends = timestamp(body.endsAt,'endsAt')
      if (ends <= starts) bad('End must be after start')
      const ids = componentIds(body.componentIds ?? [])
      if (!await storage.records.componentsExist(ids)) bad('Unknown component')
      const subscriberNotification = env.SUBSCRIBERS_READY === 'true' && subscriberEmailReady(env) && body.notifySubscribers === true ? { eventType: 'maintenance.scheduled', componentIds: ids } : undefined
      const replay = await storage.records.createMaintenance({ id: maintenanceId, name, description, startsAt: starts, endsAt: ends, componentIds: ids, now, actorEmail: user.email, receipt, previewScope: subscriberScope(env), subscriberNotification })
      if (replay) return replayReceipt(storage, receipt!, replay)
      return json({id:maintenanceId,name,description,startsAt:starts,endsAt:ends,componentIds:ids,version:1},201)
    }
    if (recordId && (method === 'PATCH' || method === 'POST')) {
      const current = await storage.records.getMaintenance(recordId)
      if (!current) throw new HttpError(404,'Maintenance not found')
      let { name, description, startsAt: starts, endsAt: ends, cancelled } = current
      let ids: string[] | undefined
      let event: 'update' | 'cancel' | 'end' = 'update'
      if (method === 'POST' && action === 'cancel') {
        if (cancelled || starts <= now) throw new HttpError(409,'Only upcoming windows can be cancelled')
        cancelled = 1; event = 'cancel'
      } else if (method === 'POST' && action === 'end') {
        if (cancelled || starts > now || ends <= now) throw new HttpError(409,'Only active windows can be ended')
        ends = Math.max(starts + 1, now); event = 'end'
      } else if (method === 'PATCH' && !action) {
        if (cancelled) throw new HttpError(409,'Cancelled windows cannot be edited')
        if (body.name !== undefined) name = string(body.name,'name',200)
        if (body.description !== undefined) description = body.description === '' ? '' : string(body.description,'description')
        if (body.startsAt !== undefined) starts = timestamp(body.startsAt,'startsAt')
        if (body.endsAt !== undefined) ends = timestamp(body.endsAt,'endsAt')
        if (body.componentIds !== undefined) {
          ids = componentIds(body.componentIds)
          if (!await storage.records.componentsExist(ids)) bad('Unknown component')
        }
      } else throw new HttpError(404,'Not found')
      if (ends <= starts) bad('End must be after start')
      const replay = await storage.records.updateMaintenance({ id: recordId, name, description, startsAt: starts, endsAt: ends, cancelled, componentIds: ids, event, version: version(body), now, actorEmail: user.email, receipt, previewScope: subscriberScope(env) })
      if (replay) return replayReceipt(storage, receipt!, replay)
      return json({id:recordId,version:Number(body.version)+1})
    }
  }

  if (resource === 'checks' && method === 'PUT' && recordId && action === 'advanced') {
    if (Object.keys(body).some(key => key !== 'version' && key !== 'advancedConfig') || !Object.hasOwn(body, 'advancedConfig')) return bad('Invalid advanced check settings')
    const submittedVersion = version(body)
    const current = await storage.monitors.configuration(recordId)
    if (!current) throw new HttpError(404, 'Check not found')
    if (current.gatusComponent) throw new HttpError(403, 'Gatus-managed component is read-only')
    if (current.version !== submittedVersion) throw new HttpError(409, 'This record changed. Reload and try again.')
    const candidate = body.advancedConfig
    const serialized = serializeAdvancedConfig(env, candidate, current.endpointId, current.expectedStatus)
    await validateMonitorAuth(env, candidate, current.endpointId)
    let unchanged = serialized === null && current.advancedConfig === null
    if (serialized !== null && current.advancedConfig !== null) {
      try { unchanged = stableJson(candidate) === stableJson(JSON.parse(current.advancedConfig)) } catch { unchanged = false }
    }
    const replay = await storage.monitors.updateAdvanced({ id: recordId, version: submittedVersion, advancedConfig: serialized, unchanged, actorEmail: user.email, receipt })
    if (replay) return replayReceipt(storage, receipt!, replay)
    return json({ id:recordId, version: unchanged ? submittedVersion : submittedVersion + 1 })
  }

  if (resource === 'checks' && (method === 'POST' && !recordId || method === 'PATCH' && recordId && !action)) {
    const componentId = string(body.componentId, 'componentId', 100)
    if (await storage.monitors.isGatusComponent(componentId)) throw new HttpError(403, 'Gatus-managed component is read-only')
    if (recordId && await storage.monitors.isGatusCheck(recordId)) throw new HttpError(403, 'Gatus-managed component is read-only')
    const endpointId = string(body.endpointId, 'endpointId', 100)
    if (!approvedEndpoints(env).some(endpoint => endpoint.id === endpointId)) bad('Unknown approved endpoint')
    if (recordId) {
      const existing = await storage.monitors.configuration(recordId)
      if (existing && existing.endpointId !== endpointId && existing.advancedConfig) {
        let previous: Json
        try { previous = JSON.parse(existing.advancedConfig) as Json } catch { return bad('Check settings are invalid') }
        if (previous.auth || previous.headers || previous.body !== undefined || previous.vaultHeaders || String(previous.method ?? '').toUpperCase() === 'POST') return bad('Use the monitor editor to change the destination of a custom request')
      }
    }
    if (!await storage.records.componentsExist([componentId])) bad('Unknown component')
    const enabled = body.enabled
    const intervalMinutes = body.intervalMinutes
    if (typeof enabled !== 'boolean') return bad('Invalid enabled')
    if (intervalMinutes !== 1 && intervalMinutes !== 5) return bad('Invalid intervalMinutes')
    if (!Number.isInteger(body.expectedStatus) || Number(body.expectedStatus) < 100 || Number(body.expectedStatus) > 599) bad('Invalid expectedStatus')
    const checkId = recordId ?? id()
    const input: MonitorMutation = { id: checkId, componentId, endpointId, enabled, intervalMinutes, expectedStatus: Number(body.expectedStatus), actorEmail: user.email, receipt }
    const submittedVersion = recordId ? version(body) : 0
    const replay = recordId ? await storage.monitors.update({ ...input, version: submittedVersion }) : await storage.monitors.create(input)
    if (replay) return replayReceipt(storage, receipt!, replay)
    return json({ id:checkId, version:submittedVersion + 1 }, recordId ? 200 : 201)
  }

  if (resource === 'users' && method === 'PATCH' && recordId && !action) {
    const role = choice(body.role,'role',['viewer','operator','admin'])
    if (recordId === user.id && role !== 'admin') throw new HttpError(409,'An admin cannot remove their own admin role')
    const replay = await storage.identities.updateRole({ id: recordId, role, version: version(body), actor: user, receipt })
    if (replay) return replayReceipt(storage, receipt!, replay)
    return json({id:recordId,role,version:Number(body.version)+1})
  }
  throw new HttpError(404, 'Not found')
}

async function bspApi(request: Request, env: Env, user: User, path: string, receipt: ReceiptContext | null = null): Promise<Response> {
  const storage = resolveStorage(env)
  const method = request.method
  const route = path.slice('/api/v1/bsp'.length)
  if (route === '/public/subscriptions' || route.startsWith('/public/subscriptions/') || route === '/admin/subscribers' || route.startsWith('/admin/subscribers/')) {
    if (route.startsWith('/admin/')) requireRole(user, 'operator')
    if (env.SUBSCRIBERS_READY !== 'true') throw new HttpError(503, 'Subscriptions are unavailable')
    return subscriberApi(request, env, user, route)
  }
  if (route === '/admin/static-mirror' || route === '/admin/static-mirror/check' || route === '/admin/static-mirror/test') {
    requireRole(user, 'admin')
    if (!env.FALLBACK_BUCKET || env.FALLBACK_READY !== 'true') throw new HttpError(503, 'Static fallback is unavailable')
    const bucket = env.FALLBACK_BUCKET
    try {
      if (route === '/admin/static-mirror' && method === 'GET') return json(await getFallback(bucket))
      if (route === '/admin/static-mirror/check' && method === 'POST') return json(await checkFallback(bucket))
      if (route === '/admin/static-mirror/test' && method === 'POST') {
        const current = await getFallback(bucket)
        if (!current.settings.enabled) throw new HttpError(409, 'Turn on static fallback before publishing')
        return json(await publishFallback(bucket, interval => buildFallbackSnapshot(env, interval)))
      }
      if (route === '/admin/static-mirror' && method === 'PUT') {
        const body = await parseBody(request)
        if (typeof body.settingsRevision !== 'string' || body.settingsRevision.length < 1 || body.settingsRevision.length > 128 || typeof body.enabled !== 'boolean' || !Number.isSafeInteger(body.intervalSeconds) || Number(body.intervalSeconds) < 60 || Number(body.intervalSeconds) > 86400 || Number(body.intervalSeconds) % 60 !== 0) return bad('Invalid static fallback settings')
        const settings = { enabled: body.enabled, intervalSeconds: Number(body.intervalSeconds) }
        // D1 and R2 do not share a transaction. Record and authorize the attempt before
        // touching R2, and record its completion separately after the write succeeds.
        const attempt = await storage.auxiliary.beginFallbackUpdate(user, settings.enabled)
        if (!attempt) throw new HttpError(403, 'Identity changed; refresh and try again')
        await saveFallback(bucket, settings, body.settingsRevision)
        try {
          await storage.auxiliary.finishFallbackUpdate(user.email, settings.enabled)
        } catch {
          // The attempt is durable, while the R2 update has already completed.
          console.error(JSON.stringify({ event: 'static_fallback_audit_completion_failed' }))
        }
        return json(settings.enabled ? await publishFallback(bucket, interval => buildFallbackSnapshot(env, interval)) : await getFallback(bucket))
      }
      throw new HttpError(405, 'Method not allowed')
    } catch (error) {
      if (error instanceof HttpError || error instanceof FallbackConflictError) throw error
      throw new HttpError(503, 'Static fallback operation failed')
    }
  }
  if (route === '/admin/system-health' && method === 'GET') {
    requireRole(user, 'admin')
    return json(await getSystemHealthReport(env))
  }
  if (route.startsWith('/admin/delivery-history/')) {
    requireRole(user, 'admin')
    if (!await storage.history.available()) throw new HttpError(503, 'Delivery history is unavailable')
    return deliveryHistoryApi(request, env, user, route)
  }
  if (route === '/admin/actions' || route.startsWith('/admin/actions/')) {
    requireRole(user, 'admin')
    if (env.ACTIONS_READY !== 'true' || !actionEndpoints(env.ACTION_ENDPOINTS).size || !await vaultKeyReadyFor(storage.vault, env.VAULT_ENCRYPTION_KEY)) throw new HttpError(503, 'Actions are unavailable')
    try { return await actionApi(request, env as unknown as ActionEnvironment, user, route) }
    catch (error) {
      if (error instanceof ActionError || error instanceof ReceiptError) throw error
      if (error instanceof Error && error.message.includes('NOT NULL constraint failed: audit_events.details')) throw new HttpError(403, 'Identity changed; refresh and try again')
      throw new HttpError(500, 'Action operation failed')
    }
  }
  if (route === '/admin/monitor-alert-channels' && method === 'GET') {
    requireRole(user, 'admin')
    if (!await notificationsReady(env)) throw new HttpError(503, 'Notifications are unavailable')
    const channels = await storage.auxiliary.alertChannels()
    const webhookReady = channelEndpoints(env.CHANNEL_ENDPOINTS)
    const vaultAvailable = webhookReady.size > 0 && await vaultKeyReadyFor(storage.vault, env.VAULT_ENCRYPTION_KEY)
    const recipients = emailDestinations(env.EMAIL_DESTINATIONS)
    return json(await Promise.all(channels.map(async channel => {
      let available = false
      if (channel.type === 'email' && emailReady(env) && env.EMAIL_FROM && channel.recipient_id) {
        const recipient = recipients.get(channel.recipient_id)
        available = !!recipient && await emailChannelFingerprint(env.EMAIL_FROM, recipient.address) === channel.email_fingerprint
      } else if (channel.type === 'webhook' && vaultAvailable && channel.secret_present !== null) {
        const endpoint = webhookReady.get(channel.endpoint_id)
        if (endpoint && await endpointFingerprint(endpoint) === channel.endpoint_fingerprint) {
          const token = (await storage.credentials.channel(env.VAULT_ENCRYPTION_KEY, channel.id, channel.version))?.value
          available = !!token && token.length <= 4096 && /^[A-Za-z0-9._~+/-]+=*$/.test(token)
        }
      }
      return { id: channel.id, name: channel.name, type: channel.type, enabled: Boolean(channel.enabled), available }
    })))
  }
  if (route === '/admin/notifications' || route.startsWith('/admin/notifications/')) {
    requireRole(user, 'admin')
    if (!await notificationsReady(env)) throw new HttpError(503, 'Notifications are unavailable')
    try { return await channelApi(request, env as unknown as ChannelEnvironment, user, route) }
    catch (error) {
      if (error instanceof ChannelError || error instanceof ReceiptError) throw error
      if (error instanceof Error && error.message.includes('NOT NULL constraint failed: audit_events.details')) throw new HttpError(403, 'Identity changed; refresh and try again')
      throw new HttpError(500, 'Notification operation failed')
    }
  }
  if (route === '/admin/vaults' || route.startsWith('/admin/vaults/')) {
    requireRole(user, 'admin')
    try { return await vaultApiForStorage(request, storage.vault, env.VAULT_ENCRYPTION_KEY, user, route) }
    catch (error) {
      if (error instanceof VaultError || error instanceof ReceiptError) throw error
      if (error instanceof Error && error.message.includes('NOT NULL constraint failed: audit_events.details')) throw new HttpError(403, 'Identity changed; refresh and try again')
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed: vault')) throw new HttpError(409, 'A vault or secret with this name already exists')
      // Never log provider, request or database errors from secret handling.
      throw new HttpError(500, 'Vault operation failed')
    }
  }
  if (route === '/admin/audit-log' && method === 'GET') {
    requireRole(user, 'admin')
    return auditPage(storage, request, subscriberScope(env))
  }
  const aliases = await storage.records.aliases()
  const refreshAliases = async () => {
    const current = await storage.records.aliases()
    for (const row of current) {
      if (!aliases.some(existing => existing.alias === row.alias)) aliases.push(row)
    }
  }
  const numberId = (type: string, uuid: unknown): number => {
    const entry = aliases.find(row => row.entity_type === type && row.entity_id === uuid)
    if (!entry) throw new Error(`Missing ${type} alias`)
    return entry.alias
  }
  const uuidId = (type: string, value: unknown): string => {
    const entry = aliases.find(row => row.entity_type === type && row.alias === Number(value))
    if (!entry) throw new HttpError(404, `Unknown ${type}`)
    return entry.entity_id
  }
  const componentUuids = (value: unknown): string[] => {
    if (!Array.isArray(value) || value.length > 100) return bad('Invalid monitorIds')
    return [...new Set(value.map(item => uuidId('component', item)))]
  }
  const incidents = async (admin: boolean) => {
    const records = await storage.records.incidents(admin)
    await refreshAliases()
    return records.map(record => ({
    ...record,
    id: numberId('incident', record.id),
    startedAt: record.createdAt,
    status: record.status,
    autoMonitorId: null,
    monitorIds: (record.componentIds as string[]).map(value => numberId('component', value)),
    monitorNames: Object.fromEntries((record.componentIds as string[]).map(value => [numberId('component', value), (record.componentNames as Record<string, string>)[value]])),
    updates: (record.updates as Json[]).map(update => ({
      ...update,
      id: numberId('update', update.id),
      incidentId: numberId('incident', record.id),
    })),
    }))
  }
  const maintenance = async (admin: boolean) => {
    const records = await storage.records.maintenance(admin, Date.now())
    await refreshAliases()
    return records.map(record => ({
    ...record,
    id: numberId('maintenance', record.id),
    state: record.state,
    monitorIds: (record.componentIds as string[]).map(value => numberId('component', value)),
    monitorNames: Object.fromEntries((record.componentIds as string[]).map(value => [numberId('component', value), (record.componentNames as Record<string, string>)[value]])),
    recurrence: 'none',
    recurrenceDays: [],
    recurrenceUntil: null,
    timezone: 'UTC',
    occurrence: { startsAt: record.startsAt, endsAt: record.endsAt },
    }))
  }
  const monitors = async (admin = false) => {
    const [activeIncidents, windows] = await Promise.all([storage.records.incidents(false), storage.records.maintenance(false, Date.now())])
    const components = await listComponents(storage, activeIncidents, windows, env)
    await refreshAliases()
    const endpoints = admin ? parseEndpoints(env.ENDPOINTS, env.OAUTH2_PROVIDERS) : new Map()
    const alertLinks = admin && user.role === 'admin'
      ? await storage.auxiliary.alertLinks() : []
    const dependencyLinks = admin && user.role === 'admin'
      ? await storage.auxiliary.dependencyLinks() : []
    const now = Date.now()
    return Promise.all(components.map(async component => {
      const check = admin && component.source !== 'gatus' ? await storage.monitors.checkForComponent(String(component.id)) : null
      const samples = admin && check ? (await checkResults(String(component.id), now - 24 * 3600000)).results : []
      const passed = samples.filter(sample => sample.status === 'up').length
      const responseTrend = Array.from({ length: 24 }, (_, index) => {
        const start = now - (24 - index) * 3600000
        const bucket = samples.filter(sample => sample.completed_at >= start && sample.completed_at < start + 3600000)
        return bucket.length ? bucket.reduce((sum, sample) => sum + sample.latency_ms, 0) / bucket.length : null
      })
      return {
        id: numberId('component', component.id),
        uuid: component.id,
        name: component.name,
        key: component.id,
        type: component.source === 'gatus' ? 'gatus' : 'https',
        ...(component.source === 'gatus' ? { source: 'gatus' } : {}),
        currentStatus: component.status === 'operational' ? 'up' : component.status === 'unknown' ? 'pending' : component.status,
        lastCheckedAt: component.lastCheckedAt,
        version: component.version,
        manualStatus: component.manualStatus,
        position: component.position,
        intervalSecs: check ? check.interval_minutes * 60 : null,
        config: { url: check ? endpoints.get(check.endpoint_id)?.name ?? '' : '' },
        tags: component.tags,
        ...(admin && user.role === 'admin' ? { channelIds: alertLinks.filter(link => link.component_id === component.id).map(link => link.channel_id) } : {}),
        ...(component.status === 'affected' ? { dependencyCauses: component.dependencyCauses } : {}),
        ...(admin && user.role === 'admin' ? { dependsOnIds: dependencyLinks.filter(link => link.dependent_id === component.id).map(link => numberId('component', link.depends_on_id)) } : {}),
        group: component.source === 'gatus' ? component.group : null,
        activity: { maintenance: component.underMaintenance, windows: [], incident: null },
        health: {
          uptime24h: samples.length ? passed * 100 / samples.length : null,
          avgResponseMs: samples.length ? samples.reduce((sum, sample) => sum + sample.latency_ms, 0) / samples.length : null,
          responseTrend,
          failureRunSince: null,
          latencyRatio: null,
        },
      }
    }))
  }
  const checkResults = async (component: string, start: number) => {
    const check = await storage.records.componentCheck(component)
    const configured = check ? parseEndpoints(env.ENDPOINTS, env.OAUTH2_PROVIDERS).get(check.endpoint_id) : undefined
    const matches = check?.enabled && check.fingerprint && configured && await endpointFingerprint(configured) === check.fingerprint
    return { results: matches ? await storage.records.checkHistory(component, check!.fingerprint!, start) : [] }
  }
  if (route === '/admin/monitors/test' && method === 'POST') {
    requireRole(user, 'admin')
    const body = await parseBody(request)
    const endpointId = string(body.endpointId, 'endpointId', 100)
    if (!approvedEndpoints(env).some(endpoint => endpoint.id === endpointId)) return bad('Unknown approved endpoint')
    if (!Number.isInteger(body.expectedStatus) || Number(body.expectedStatus) < 100 || Number(body.expectedStatus) > 599) return bad('Invalid expectedStatus')
    serializeAdvancedConfig(env, body.advancedConfig, endpointId, Number(body.expectedStatus))
    const config = body.advancedConfig as Record<string, unknown> | null
    let payload: unknown = { endpointId, expectedStatus: body.expectedStatus, advancedConfig: body.advancedConfig }
    const hasCredentials = config?.auth !== undefined || Boolean(config?.vaultHeaders && Object.keys(config.vaultHeaders as object).length > 0)
    if (hasCredentials) await validateMonitorAuth(env, config, endpointId)
    let same = false
    if (typeof body.checkId === 'string' && Number.isSafeInteger(body.checkVersion)) {
      const candidate = await storage.monitors.configuration(body.checkId)
      const saved = candidate?.version === body.checkVersion ? candidate : null
      try {
        if (saved && saved.endpointId === endpointId && saved.expectedStatus === body.expectedStatus) {
          const stored: unknown = saved.advancedConfig === null ? { timeoutMs: 5000, attempts: 1 } : JSON.parse(saved.advancedConfig)
          if (stored && typeof stored === 'object' && !Array.isArray(stored) && parsePersistedHttpConfig(stored, endpointId, 'validation', Number(body.expectedStatus)) && config) {
            same = stableJson(effectiveTestConfig(stored as Json)) === stableJson(effectiveTestConfig(config))
          }
        }
      } catch { /* invalid stored configuration */ }
      if (same) payload = { checkId: body.checkId, checkVersion: body.checkVersion }
    }
    if (hasCredentials && !same) {
      if (typeof body.checkId !== 'string' || !Number.isSafeInteger(body.checkVersion)) return bad('Save authentication settings before testing')
      throw new HttpError(409, 'Save authentication settings before testing')
    }
    if (!env.PROBE) throw new HttpError(503, 'Monitor testing is unavailable')
    try { return await requestProbeTest(env.PROBE, payload, request.signal) }
    catch (error) { if (error instanceof ProbeTestTimeout) throw new HttpError(504, 'Monitor test timed out'); throw error }
  }
  if ((route === '/admin/monitors' && method === 'POST') || (/^\/admin\/monitors\/[^/]+$/.test(route) && method === 'PATCH')) {
    requireRole(user, 'operator')
    if (!receipt) return bad('Idempotency-Key is required')
    const body = receipt.body
    const name = string(body.name, 'name', 200)
    const manualStatus = choice(body.manualStatus ?? 'operational', 'manualStatus', healthStatuses)
    const position = body.position === undefined ? 0 : timestamp(body.position, 'position')
    const creating = method === 'POST'
    const tags = body.tags === undefined ? (creating ? '[]' : null) : serializeMonitorTags(body.tags)
    const componentId = creating ? id() : uuidId('component', route.split('/').at(-1))
    if (!creating && await storage.monitors.isGatusComponent(componentId)) throw new HttpError(403, 'Gatus-managed component is read-only')
    const componentVersion = creating ? 0 : version(body)
    let channelIds: string[] | undefined
    let expectedChannelIds: string[] | undefined
    const channelArray = (value: unknown): string[] => {
      if (!Array.isArray(value) || value.length > 20 || value.some(item => typeof item !== 'string' || !/^[a-f0-9-]{36}$/.test(item)) || new Set(value).size !== value.length) return bad('Invalid alert channels')
      return value as string[]
    }
    if (body.channelIds !== undefined) {
      requireRole(user, 'admin')
      if (!await notificationsReady(env)) throw new HttpError(503, 'Notifications are unavailable')
      channelIds = channelArray(body.channelIds)
      if (creating) {
        if (body.expectedChannelIds !== undefined) return bad('Invalid alert channels')
      } else expectedChannelIds = channelArray(body.expectedChannelIds)
    } else if (body.expectedChannelIds !== undefined) return bad('Invalid alert channels')
    let dependencyIds: string[] | undefined
    if (body.dependsOnIds !== undefined) {
      requireRole(user, 'admin')
      if (!Array.isArray(body.dependsOnIds) || body.dependsOnIds.length > 100 || body.dependsOnIds.some(value => !Number.isSafeInteger(value) || Number(value) < 1) || new Set(body.dependsOnIds).size !== body.dependsOnIds.length) return bad('Invalid dependencies')
      dependencyIds = body.dependsOnIds.map(value => uuidId('component', value))
      if (dependencyIds.includes(componentId)) return bad('A monitor cannot depend on itself')
    }
    const check = body.check
    let current: StoredCheck | null = null
    let checkData: { id: string; endpointId: string; enabled: boolean; intervalMinutes: number; expectedStatus: number; advancedConfig: string | null; changed: boolean } | null = null
    if (check !== undefined) {
      requireRole(user, 'admin')
      if (!check || typeof check !== 'object' || Array.isArray(check)) return bad('Invalid check')
      const input = check as Json
      const endpointId = string(input.endpointId, 'endpointId', 100)
      if (!approvedEndpoints(env).some(endpoint => endpoint.id === endpointId)) return bad('Unknown approved endpoint')
      if (typeof input.enabled !== 'boolean' || (input.intervalMinutes !== 1 && input.intervalMinutes !== 5)) return bad('Invalid check settings')
      if (!Number.isInteger(input.expectedStatus) || Number(input.expectedStatus) < 100 || Number(input.expectedStatus) > 599) return bad('Invalid expectedStatus')
      const advanced = input.advancedConfig ?? null
      const serialized = serializeAdvancedConfig(env, advanced, endpointId, Number(input.expectedStatus))
      await validateMonitorAuth(env, advanced, endpointId)
      current = creating ? null : await storage.monitors.checkForComponent(componentId)
      if (current && (input.id !== current.id || input.version !== current.config_version)) throw new HttpError(409, 'This check changed. Reload and try again.')
      if (!current && (input.id !== undefined || input.version !== undefined)) throw new HttpError(409, 'This check changed. Reload and try again.')
      const changed = !current || current.endpoint_id !== endpointId || Boolean(current.enabled) !== input.enabled || current.interval_minutes !== input.intervalMinutes || current.expected_status !== input.expectedStatus || current.advanced_config !== serialized
      checkData = { id: current?.id ?? id(), endpointId, enabled: input.enabled, intervalMinutes: Number(input.intervalMinutes), expectedStatus: Number(input.expectedStatus), advancedConfig: serialized, changed }
    }
    const saved = await storage.monitors.saveEditor({
      componentId, creating, componentVersion, name, manualStatus, position, tags, actor: user, receipt,
      channelIds, expectedChannelIds, dependencyIds, current, check: checkData,
    })
    return json({ id: saved.result_alias, version: saved.result_version }, saved.status)
  }
  if (route === '/auth/me' && method === 'GET') return json({ id: user.id, email: user.email, role: user.role, version: user.version, serverTime: Date.now() })
  if (route === '/capabilities' && method === 'GET') {
    const vaultAvailable = await vaultKeyReadyFor(storage.vault, env.VAULT_ENCRYPTION_KEY)
    const notificationsAvailable = await notificationsReady(env)
    const historyAvailable = await storage.history.available()
    const actionsAvailable = vaultAvailable && env.ACTIONS_READY === 'true' && actionEndpoints(env.ACTION_ENDPOINTS).size > 0
    return json({ supportedRoutes: ['/admin/', '/admin/monitors', '/admin/incidents', '/admin/maintenance', '/admin/users', '/admin/audit-log', '/admin/system-health', ...(env.SUBSCRIBERS_READY === 'true' ? ['/admin/subscribers'] : []), ...(historyAvailable ? ['/admin/delivery-history'] : []), ...(env.BACKUPS && env.BACKUPS_READY === 'true' ? ['/admin/backups'] : []), ...(vaultAvailable ? ['/admin/vault'] : []), ...(notificationsAvailable ? ['/admin/notifications'] : []), ...(actionsAvailable ? ['/admin/actions'] : []), ...(env.FALLBACK_BUCKET && env.FALLBACK_READY === 'true' ? ['/admin/static-fallback'] : [])], vault: vaultAvailable, monitorAuth: vaultAvailable && env.MONITOR_AUTH_READY === 'true', monitorRequest: env.MONITOR_REQUEST_READY === 'true', subscriptions: env.SUBSCRIBERS_READY === 'true', subscriberDelivery: await subscriberDeliveryReady(env), notifications: notificationsAvailable, actions: actionsAvailable, dependencies: true, templates: false, recurringMaintenance: false, retentionDays: 14, monitorModal: env.MONITOR_MODAL === 'upstream' })
  }
  if (method === 'GET' && route === '/public/locales') return json([])
  if (method === 'GET' && route.startsWith('/public/locales/')) return json({ translations: {} })
  if (method === 'GET' && route === '/public/access') return json({ private: true, signedIn: true, email: user.email, role: user.role, passwordChangeRequired: false, branding: null })
  if (method === 'GET' && route === '/public/status') {
    const [items, incidentList, windows] = await Promise.all([monitors(), incidents(false), maintenance(false)])
    const visible = new Map(items.map(item => [item.uuid, item.id]))
    const monitorDependencies = items.flatMap(item => item.currentStatus === 'affected' && Array.isArray(item.dependencyCauses) ? item.dependencyCauses.flatMap((cause: unknown) => typeof cause === 'string' && visible.has(cause) ? [{ dependentId: item.id, dependsOnId: visible.get(cause) }] : []) : [])
    return json({ branding: null, monitors: items, activeIncidents: incidentList.filter(item => item.status !== 'resolved'), activeMaintenanceWindows: windows.filter(item => item.state === 'active'), monitorDependencies })
  }
  if (method === 'GET' && route === '/public/layout') {
    const items = await monitors()
    const children: Json[] = []
    const groups = new Map<string, Json>()
    for (const item of items) {
      const node = { id: `component-${item.id}`, type: 'monitor', monitorId: item.id, showUptimeBar: item.source !== 'gatus' }
      if (item.source !== 'gatus' || typeof item.group !== 'string' || !item.group) { children.push(node); continue }
      let group = groups.get(item.group)
      if (!group) {
        group = { id: `gatus-group-${item.id}`, type: 'group', label: item.group, collapsible: false, children: [] }
        groups.set(item.group, group)
        children.push(group)
      }
      ;(group.children as Json[]).push(node)
    }
    children.push({ id: 'incidents', type: 'incidents', filter: 'all', limit: 20 }, { id: 'maintenance', type: 'maintenance', filter: 'all', limit: 200 })
    return json({ branding: null, tree: { id: 'page', type: 'page', children } })
  }
  if (method === 'GET' && route === '/public/incidents') return json(await incidents(false))
  if (method === 'GET' && route === '/public/maintenances') return json(await maintenance(false))
  const uptime = /^\/public\/monitor\/(\d+)\/uptime$/.exec(route)
  if (method === 'GET' && uptime) {
    const component = uuidId('component', uptime[1])
    const params = new URL(request.url).searchParams
    const days = Math.min(14, Math.max(1, Number(params.get('days')) || 14))
    const now = Date.now()
    const start = Math.floor(now / 86400000) * 86400000 - (days - 1) * 86400000
    const results = await checkResults(component, start)
    let total = 0
    let up = 0
    const daily = Array.from({ length: days }, (_, index) => {
      const from = start + index * 86400000
      const samples = results.results.filter(result => result.completed_at >= from && result.completed_at < from + 86400000)
      const passed = samples.filter(result => result.status === 'up').length
      total += samples.length
      up += passed
      return { date: new Date(from).toISOString().slice(0, 10), status: !samples.length ? 'no-data' : samples.some(sample => sample.status === 'down') ? 'down' : passed === samples.length ? 'up' : 'degraded', uptimePct: samples.length ? 100 * passed / samples.length : 0, checksTotal: samples.length, checksUp: passed }
    })
    return json({ monitorId: Number(uptime[1]), days: daily, overallUptimePct: total ? 100 * up / total : null })
  }
  if (!route.startsWith('/admin/')) throw new HttpError(404, 'Not found')
  const parts = route.slice('/admin/'.length).split('/')
  const [resource, recordId, action] = parts
  if (parts.length > 3 || parts.some(part => !part)) throw new HttpError(404, 'Not found')
  requireRole(user, ['checks', 'endpoints', 'users', 'audit'].includes(resource!) ? 'admin' : 'operator')
  if (method === 'GET') {
    if (resource === 'monitors' && recordId && action === 'history' && parts.length === 3) {
      const component = uuidId('component', recordId)
      if (await storage.monitors.isGatusComponent(component)) return json({ source: 'gatus', historyAvailable: false, retentionDays: 0, results: [] })
      const results = await checkResults(component, Date.now() - 14 * 86400000)
      return json({ retentionDays: 14, results: results.results.map(result => ({ completedAt: result.completed_at, status: result.status, httpStatus: result.http_status, latencyMs: result.latency_ms })) })
    }
    if (resource === 'monitors' && !recordId) return json(await monitors(true))
    if (resource === 'incidents' && !recordId) return json(await incidents(true))
    if (resource === 'maintenance' && !recordId) return json(await maintenance(true))
  }
  if (resource === 'incidents' && method === 'POST' && !recordId) {
    const body = await parseBody(request)
    const incidentId = id()
    const title = string(body.title, 'title', 200)
    const impact = choice(body.impact ?? 'minor', 'impact', impacts)
    const status = choice(body.status ?? 'investigating', 'status', incidentStatuses.slice(0, 3))
    const message = string(body.body, 'body')
    if (typeof body.draft !== 'boolean') bad('Invalid draft')
    if (!body.draft) await requireSubscriberDelivery(env, body.notifySubscribers)
    const ids = componentUuids(body.monitorIds ?? [])
    if (!await storage.records.componentsExist(ids)) bad('Unknown component')
    const now = Date.now()
    const subscriberNotification = !body.draft && env.SUBSCRIBERS_READY === 'true' && subscriberEmailReady(env) && body.notifySubscribers === true ? { eventType: 'incident.created', componentIds: ids } : undefined
    const replay = await storage.records.createIncident({ id: incidentId, title, impact, status, draft: body.draft as boolean, body: message, componentIds: ids, now, actorEmail: user.email, receipt, includeAlias: true, previewScope: subscriberScope(env), subscriberNotification })
    if (replay) return replayReceipt(storage, receipt!, replay)
    const alias = await storage.records.alias('incident', incidentId)
    return json({ id: alias ?? undefined, version: 1 }, 201)
  }
  if (resource === 'monitors' && recordId && method !== 'GET') {
    const component = uuidId('component', recordId)
    if (await storage.monitors.isGatusComponent(component)) throw new HttpError(403, 'Gatus-managed component is read-only')
  }
  const supported = ['incidents', 'maintenance', 'components', 'checks', 'endpoints', 'users', 'audit']
  if (!resource || !supported.includes(resource)) throw new HttpError(404, 'Not found')
  let targetId = recordId
  if (recordId && (resource === 'incidents' || resource === 'maintenance')) targetId = uuidId(resource === 'incidents' ? 'incident' : 'maintenance', recordId)
  let payload: Json | undefined
  if (!['GET', 'HEAD'].includes(method)) {
    payload = await parseBody(request)
    if (payload.monitorIds !== undefined) {
      payload.componentIds = componentUuids(payload.monitorIds)
      delete payload.monitorIds
    }
    if (resource === 'maintenance' && payload.description === null) payload.description = ''
  }
  const target = ['/api/v1/admin', resource, targetId, action].filter(Boolean).join('/')
  const forwarded = new Request(request.url, { method, headers: request.headers, ...(payload ? { body: JSON.stringify(payload) } : {}) })
  return api(forwarded, env, user, target, receipt)
}

async function buildFallbackSnapshot(env: Env, intervalSeconds: number) {
  const user: User = { id: '', issuer: '', subject: '', email: '', role: 'viewer', version: 0 }
  const read = async (route: string) => {
    const url = new URL(`/api/v1/bsp/public/${route}`, 'https://fallback.internal')
    const response = await bspApi(new Request(url), env, user, url.pathname)
    if (!response.ok) throw new Error('Snapshot source unavailable')
    return response.json()
  }
  const [status, layout, incidents, maintenances, locales] = await Promise.all([
    read('status'), read('layout'), read('incidents'), read('maintenances'), read('locales'),
  ]) as [Record<string, unknown>, unknown, unknown[], unknown[], unknown[]]
  const monitors = status.monitors as Array<{ id: number; source?: string }>
  const uptimeEntries = await Promise.all(monitors.filter(monitor => monitor.source !== 'gatus').map(async monitor => [String(monitor.id), await read(`monitor/${monitor.id}/uptime?days=14`)] as const))
  return { schemaVersion: 1, generatedAt: Date.now(), intervalSeconds, showBanner: true, status, layout, incidents, maintenances, uptime: Object.fromEntries(uptimeEntries), locales, translations: {} }
}

export async function scheduledFallback(env: Env): Promise<void> {
  if (env.SUBSCRIBERS_READY === 'true' && subscriberEmailReady(env)) {
    try { await flushSubscriberDeliveries(env) }
    catch { console.error(JSON.stringify({ event: 'subscriber_dispatch_failed' })) }
  }
  if (env.FALLBACK_BUCKET && env.FALLBACK_READY === 'true') {
    resolveStorage(env)
    try { await publishFallback(env.FALLBACK_BUCKET, interval => buildFallbackSnapshot(env, interval), true) }
    catch (error) { if (!(error instanceof FallbackConflictError)) throw error }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let receipt: ReceiptContext | null = null
    try {
      const url = new URL(request.url)
      const storage = resolveStorage(env)
      // The shared gateway checks preview identity before choosing a release.
      // This check must not create or update a user in the shared database.
      if (url.pathname === '/api/v1/auth/preview-verify') {
        if (request.method !== 'GET') throw new HttpError(405, 'Method not allowed')
        await accessIdentity(request, env)
        return json({ ok: true })
      }
      const user = await authenticate(request, env)
      if (!['GET','HEAD','OPTIONS'].includes(request.method) && request.headers.get('origin') !== url.origin) throw new HttpError(403,'Invalid request origin')
      if (url.pathname === '/api/v1/bsp/admin/backups' || /^\/api\/v1\/bsp\/admin\/backups\/[a-f0-9]{64}\/(verify|download)$/.test(url.pathname)) {
        requireRole(user, 'admin')
        if (!env.BACKUPS || env.BACKUPS_READY !== 'true') throw new HttpError(503, 'Backups are unavailable')
        const path = url.pathname.slice('/api/v1/bsp/admin'.length)
        const headers = new Headers()
        let backupId = ''
        if (request.method === 'POST' && path === '/backups') {
          const intent = await receiptContext(request, user)
          if (!intent || Object.keys(intent.body).length) return bad('An idempotent empty backup request is required')
          const bytes = new TextEncoder().encode(`${user.id}\n${intent.key}`)
          backupId = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('')
          headers.set('x-backup-id', backupId)
          headers.set('x-backup-created-at', intent.key.slice(0, 13))
        } else if (request.method !== 'GET') throw new HttpError(405, 'Method not allowed')
        const result = await env.BACKUPS.fetch(new Request(`https://backup.internal${path}${request.method === 'GET' ? url.search : ''}`, { method: request.method, headers }))
        if (backupId && result.status === 202) {
          await storage.auxiliary.recordBackup(user.email, backupId)
        }
        return result
      }
      if (!['GET','HEAD','OPTIONS'].includes(request.method) && request.headers.has('Idempotency-Key')) {
        const normalized = url.pathname.replace(/^\/api\/v1\/bsp\//, '/api/v1/')
        const resource = /^\/api\/v1\/admin\/([^/]+)/.exec(normalized)?.[1]
        if (!resource || !['components','incidents','maintenance','checks','users','monitors'].includes(resource)) throw new HttpError(400, 'Idempotency is not available for this route')
        requireRole(user, ['checks','users'].includes(resource) ? 'admin' : 'operator')
        receipt = await receiptContext(request, user, subscriberScope(env))
        if (receipt) {
          const existing = await storage.receipts.find(receipt)
          if (existing) return replayReceipt(storage, receipt, existing)
        }
      }
      try {
        if (url.pathname.startsWith('/api/v1/bsp/')) return await bspApi(request,env,user,url.pathname,receipt)
        if (url.pathname.startsWith('/api/')) return await api(request,env,user,url.pathname,receipt)
      } catch (error) {
        if (receipt) {
          const existing = await storage.receipts.find(receipt)
          if (existing) return replayReceipt(storage, receipt, existing)
        }
        throw error
      }
      if (url.pathname.startsWith('/admin')) requireRole(user,'operator')
      const asset = await env.ASSETS.fetch(request)
      if (asset.status !== 404 || !request.headers.get('accept')?.includes('text/html')) return asset
      const fallback = new URL('/',url)
      return env.ASSETS.fetch(new Request(fallback,request))
    } catch (error) {
      if (error instanceof StorageConfigurationError) return json({error:'Storage unavailable'},503)
      if (error instanceof FallbackConflictError) return json({error:'Static fallback changed. Reload and try again.'},409)
      if (error instanceof ActionError) return json({error:error.message},error.status)
      if (error instanceof SubscriberError) return json({error:error.message},error.status)
      if (error instanceof ChannelError) return json({error:error.message},error.status)
      if (error instanceof VaultError) return json({error:error.message},error.status)
      if (error instanceof ReceiptError) return json({error:error.message,...(error.code ? {code:error.code} : {})},error.status)
      if (error instanceof HttpError) return json({error:error.message},error.status)
      if (error instanceof Error && error.message.includes('Inactive Gatus source cannot be associated')) return json({error:'Inactive Gatus source cannot be associated'},409)
      if (error instanceof Error && error.message.includes('Gatus-managed component is read-only')) return json({error:'Gatus-managed component is read-only'},403)
      if (error instanceof Error && error.message.includes('notification channel monitor limit reached')) return json({error:'A channel can be assigned to at most 20 monitors. Remove an assignment before adding another.'},409)
      if (error instanceof Error && (error.message.includes('maximum enabled checks reached') || error.message.includes('UNIQUE constraint failed: http_checks.component_id'))) return json({error:'Check limit reached or component already has a check'},409)
      console.error(JSON.stringify({event:'request_error',message:error instanceof Error ? error.message : 'Unknown error'}))
      return json({error:'Internal server error'},500)
    }
  },
}
