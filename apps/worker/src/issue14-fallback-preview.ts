// Temporary read-only fixture for the issue 14 fallback preview. This file is
// branch-only and must not be merged into main.
import { actionApi } from './actions'
import { actionEndpoints, type ActionEnvironment } from './actions-runtime'
import { vaultKeyReady } from './vault'
const selector = 'branch-7c1dbb4aeaae192960d96d83'
const scope = 'd8e1d93c8604972668312e5a916f5a61a8ab8774a4ac10c66413db1b033909dd'
const componentId = 'c1400000-0000-4000-8000-000000000001'
const checkId = 'c1400000-0000-4000-8000-000000000002'
const actionId = 'c1400000-0000-4000-8000-000000000003'
const unavailableId = 'c1400000-0000-4000-8000-000000000004'
const uncertainId = 'c1400000-0000-4000-8000-000000000005'
// The fixture grant is short-lived even if its Workers are not retired promptly.
const notBefore = 1796227200000 // 2026-12-02 16:00 UTC
const expiresAt = 1796400000000 // 2026-12-04 16:00 UTC

export type FallbackPreviewEnv = {
  API_SCOPE?: string
  DEPLOYMENT_ENVIRONMENT?: string
  PREVIEW_SUBSCRIBER_REQUIRED?: string
  PREVIEW_SUBSCRIBER_SCOPE?: string
  PREVIEW_RELEASE?: string
  PREVIEW_FIXTURE?: Fetcher
  ACTIONS_READY?: string
  ACTION_ENDPOINTS?: string
  VAULT_ENCRYPTION_KEY?: string
  DB: D1Database
}
type PreviewUser = { id: string; email: string; version: number; role: string; previewBrowser?: true }
type Run = { actionId:string; checkId:string; scheduledAt:number; status:string; state:string; updatedAt:number }

export function isFallbackPreviewViewer(env: FallbackPreviewEnv, user: PreviewUser, request: Request, now = Date.now()): boolean {
  return Number.isSafeInteger(now) && now >= notBefore && now < expiresAt &&
    env.API_SCOPE === 'operations' && env.DEPLOYMENT_ENVIRONMENT === 'staging' &&
    env.PREVIEW_SUBSCRIBER_REQUIRED === 'true' && env.PREVIEW_SUBSCRIBER_SCOPE === scope &&
    typeof env.PREVIEW_FIXTURE?.fetch === 'function' && /^[a-f0-9]{40}$/.test(env.PREVIEW_RELEASE ?? '') &&
    request.headers.get('X-Status-Preview') === selector && request.headers.get('X-Status-Preview-Release') === env.PREVIEW_RELEASE &&
    user.id === 'preview-browser' && user.role === 'viewer' && user.previewBrowser === true
}

export async function fallbackPreviewRead(env: FallbackPreviewEnv, user: PreviewUser, request: Request, route: string): Promise<Response | null> {
  if (request.method !== 'GET' || !isFallbackPreviewViewer(env, user, request)) return null
  if (!['/admin/actions','/admin/actions/destinations','/admin/actions/checks','/admin/actions/runs'].includes(route)) return null
  if (env.ACTIONS_READY !== 'true' || !actionEndpoints(env.ACTION_ENDPOINTS).size || !await vaultKeyReady(env.DB, env.VAULT_ENCRYPTION_KEY)) {
    return Response.json({ error:'Actions are unavailable' }, { status:503, headers:{'Cache-Control':'no-store'} })
  }
  if (route === '/admin/actions/destinations') return Response.json([], { headers: { 'Cache-Control': 'no-store' } })
  let rows: unknown[]
  if (route === '/admin/actions') {
    rows = (await env.DB.prepare(`SELECT id,name,endpoint_id AS endpointId,trigger_status AS triggerStatus,
      vault_id AS vaultId,secret_id AS secretId,enabled,version FROM worker_actions
      WHERE id=? AND name='ISS14 fallback synthetic action' AND endpoint_id='synthetic-disabled' AND enabled=0
        AND NOT EXISTS (SELECT 1 FROM worker_action_checks WHERE action_id=worker_actions.id)
        AND NOT EXISTS (SELECT 1 FROM monitor_action_links WHERE action_id=worker_actions.id)`)
      .bind(actionId).all()).results.map(row => ({ ...row, checkIds: [] }))
  } else if (route === '/admin/actions/checks') {
    rows = (await env.DB.prepare(`SELECT h.id,c.name,h.component_id AS componentId,h.config_version AS configVersion
      FROM http_checks h JOIN components c ON c.id=h.component_id
      WHERE h.id=? AND c.id=? AND c.name='ISS14 fallback synthetic monitor' AND h.enabled=0
        AND NOT EXISTS (SELECT 1 FROM gatus_sources WHERE component_id=c.id)`)
      .bind(checkId, componentId).all()).results
  } else if (route === '/admin/actions/runs') {
    const allowed = (await env.DB.prepare(`SELECT o.action_id AS actionId,o.check_id AS checkId,o.scheduled_at AS scheduledAt,
      o.status,o.state,o.updated_at AS updatedAt FROM worker_action_outbox o
      JOIN worker_actions a ON a.id=o.action_id JOIN http_checks h ON h.id=o.check_id
      JOIN components c ON c.id=h.component_id
      WHERE ((o.id=? AND o.state='unavailable') OR (o.id=? AND o.state='uncertain'))
        AND a.id=? AND a.name='ISS14 fallback synthetic action' AND a.endpoint_id='synthetic-disabled' AND a.enabled=0
        AND h.id=? AND h.enabled=0 AND c.id=? AND c.name='ISS14 fallback synthetic monitor'
        AND NOT EXISTS (SELECT 1 FROM worker_action_checks WHERE action_id=a.id)
        AND NOT EXISTS (SELECT 1 FROM monitor_action_links WHERE action_id=a.id)
      ORDER BY o.created_at DESC`).bind(unavailableId, uncertainId, actionId, checkId, componentId).all<Run>()).results
    // Exercise the actual Action runs API, but return only rows independently
    // verified as the two disabled, unlinked synthetic fixture records.
    const response = await actionApi(request, env as ActionEnvironment, user, route)
    if (!response.ok) return response
    const actual = await response.json() as Run[]
    rows = actual.filter(run => allowed.some(item => item.actionId === run.actionId && item.checkId === run.checkId &&
      item.scheduledAt === run.scheduledAt && item.state === run.state && item.status === run.status && item.updatedAt === run.updatedAt))
  } else return null
  return Response.json(rows, { headers: { 'Cache-Control': 'no-store' } })
}
