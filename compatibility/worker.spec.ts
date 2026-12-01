import { test, expect } from '@playwright/test'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { normalize, responseBody, responseRawBody, writeCapture, type Observation } from './capture'

// The baseline's gateway and scoped API entry points execute in workerd. The
// only external service is a local signing key for synthetic Access users.
test('legacy and BSP routes preserve role and failed-write boundaries', async ({ page }) => {
  const issuer = 'https://test.cloudflareaccess.com'
  const audience = 'status-test'
  const keys = await generateKeyPair('RS256', { extractable: true })
  const jwk = { ...await exportJWK(keys.publicKey), kid: 'compatibility', alg: 'RS256', use: 'sig' }
  const token = async (role: string) => new SignJWT({ email: `${role}@example.test` })
    .setProtectedHeader({ alg: 'RS256', kid: 'compatibility' }).setIssuer(issuer).setAudience(audience)
    .setSubject(`compatibility-${role}`).setIssuedAt().setExpirationTime('10m').sign(keys.privateKey)
  const viewer = await token('viewer')
  const operator = await token('operator')
  const bundle = async (entry: string) => (await build({ entryPoints: [resolve(entry)], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022' })).outputFiles[0]!.text
  const worker = await bundle('../worker/src/index.ts')
  const gateway = await bundle('../gateway/index.ts')
  const scoped = await bundle('../gateway/api.ts')
  const assets = async (request: Request) => {
    const pathname = new URL(request.url).pathname
    const file = pathname.startsWith('/assets/') ? pathname.slice(1) : 'index.html'
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html'
    return new Response(await readFile(resolve('dist', file)), { headers: { 'content-type': type } })
  }
  const uiAssets = (directory: string) => async (request: Request) => {
    const pathname = new URL(request.url).pathname
    const file = pathname.startsWith('/assets/') ? pathname.slice(1) : 'index.html'
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html'
    return new Response(await readFile(resolve('../', directory, 'dist', file)), { headers: { 'content-type': type } })
  }
  const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [
      { name: 'gateway', modules: true, script: gateway, compatibilityDate: '2026-11-23', bindings: { UI_MODE: 'legacy' }, serviceBindings: { API: 'api', STATUS_API: 'status', MONITORING_API: 'monitoring', STATUS_UI: assets, ADMIN_UI: assets } },
      { name: 'gateway-bsp', modules: true, script: gateway, compatibilityDate: '2026-11-23', bindings: { UI_MODE: 'upstream' }, serviceBindings: { API: 'api', STATUS_API: 'status', MONITORING_API: 'monitoring', STATUS_UI: uiAssets('status'), ADMIN_UI: uiAssets('admin') } },
      ...['api', 'status', 'monitoring'].map(name => ({ name, modules: true, script: name === 'api' ? worker : scoped, compatibilityDate: '2026-11-23', d1Databases: { DB: 'compatibility' }, bindings: { ACCESS_TEAM_DOMAIN: 'test.cloudflareaccess.com', ACCESS_AUD: audience, ENDPOINTS: '[]', API_SCOPE: name }, serviceBindings: { ASSETS: assets }, outboundService: async (request: Request) => request.url === `${issuer}/cdn-cgi/access/certs` ? Response.json({ keys: [jwk] }) : new Response('Unexpected external request', { status: 403 }) })),
    ],
  }))
  try {
    const db = await mf.getD1Database('DB', 'api')
    for (const file of (await readdir(resolve('../worker/migrations'))).filter(name => name.endsWith('.sql')).sort()) {
      const sql = await readFile(resolve('../worker/migrations', file), 'utf8')
      const parts = sql.replace(/^\s*--.*$/gm, '').split(/(?=CREATE TRIGGER |DROP TRIGGER )/)
      const statements = parts.shift()!.split(';').map(value => value.trim()).filter(Boolean)
      statements.push(...parts.map(value => value.trim()).filter(Boolean))
      await db.batch(statements.map(statement => db.prepare(statement)))
    }
    const now = 1700000000000
    await db.prepare('INSERT INTO components (id,name,position,manual_status,updated_at) VALUES (?,?,?,?,?)').bind('public', 'Public service', 0, 'operational', now).run()
    await db.prepare('INSERT INTO components (id,name,position,manual_status,updated_at) VALUES (?,?,?,?,?)').bind('internal', 'Internal service', 1, 'operational', now).run()
    for (const [id, title, draft] of [['published', 'Published incident', 0], ['draft', 'Draft incident', 1], ['no-link', 'No linked service', 0], ['no-update', 'No updates', 0]] as const) {
      await db.prepare('INSERT INTO incidents (id,title,status,impact,draft,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').bind(id, title, 'investigating', 'minor', draft, now, now).run()
    }
    await db.prepare('INSERT INTO incident_components (incident_id,component_id) VALUES (?,?)').bind('published', 'public').run()
    await db.prepare('INSERT INTO incident_components (incident_id,component_id) VALUES (?,?)').bind('no-update', 'public').run()
    await db.prepare('INSERT INTO incident_updates (id,incident_id,body,status,posted_at) VALUES (?,?,?,?,?)').bind('update', 'published', 'Investigating', 'investigating', now).run()
    await db.prepare('INSERT INTO maintenance (id,name,starts_at,ends_at,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('past', 'Past maintenance', now - 7200000, now - 3600000, now, now).run()
    const request = (path: string, identity: string, method = 'GET', body?: object) => mf.dispatchFetch(`http://board.test${path}`, { method, headers: { 'cf-access-jwt-assertion': identity, origin: 'http://board.test', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' })
    expect((await request('/api/v1/auth/me', operator)).status).toBe(200)
    await db.prepare("UPDATE users SET role='operator' WHERE subject='compatibility-operator'").run()
    expect((await request('/api/v1/auth/me', viewer)).status).toBe(200)
    let currentToken = viewer
    let activeDispatcher = await mf.getWorker('gateway')
    const seen: string[] = []
    const browserCalls: Record<string, string[]> = {}
    await page.route('http://board.test/**', async route => {
      const req = route.request()
      if (new URL(req.url()).pathname.startsWith('/api/')) seen.push(`${req.method()} ${new URL(req.url()).pathname}${new URL(req.url()).search}`)
      const headers: Record<string, string> = { ...req.headers(), 'cf-access-jwt-assertion': currentToken }
      if (req.method() === 'GET') delete headers['origin']
      const init = { method: req.method(), headers, body: req.postData() ?? undefined, redirect: 'manual' as const }
      const response = req.method() === 'GET' ? await activeDispatcher.fetch(req.url(), init) : await mf.dispatchFetch(req.url(), init)
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) })
    })
    await page.goto('/')
    await expect(page.getByText('Public service').first()).toBeVisible()
    expect(seen).toContain('GET /api/v1/public/status')
    expect(seen).toContain('GET /api/v1/public/incidents')
    expect(seen).toContain('GET /api/v1/public/maintenances')
    await page.waitForLoadState('networkidle')
    browserCalls['legacy-reader'] = [...new Set(seen)].sort()
    seen.length = 0
    currentToken = operator
    await page.goto('/admin/')
    await expect(page.getByRole('heading', { name: 'Manage status' })).toBeVisible()
    expect(seen).toContain('GET /api/v1/admin/incidents')
    expect(seen).toContain('GET /api/v1/admin/maintenance')
    await page.waitForLoadState('networkidle')
    browserCalls['legacy-operator'] = [...new Set(seen)].sort()
    seen.length = 0
    activeDispatcher = await mf.getWorker('gateway-bsp')
    currentToken = viewer
    await page.goto('/')
    await expect(page.getByText('Public service').first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    browserCalls['bsp-reader'] = [...new Set(seen)].sort()
    seen.length = 0
    currentToken = operator
    await page.goto('/admin/incidents')
    await expect(page.getByText('Draft incident').first()).toBeVisible()
    await page.goto('/admin/maintenance')
    await page.getByRole('button', { name: /^past/ }).click()
    await expect(page.getByText('Past maintenance').first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    browserCalls['bsp-operator'] = [...new Set(seen)].sort()
    seen.length = 0
    const incidentCount = async () => Number((await db.prepare('SELECT count(*) AS count FROM incidents').first<{ count: number }>())!.count)
    const auditCount = async () => Number((await db.prepare('SELECT count(*) AS count FROM audit_events').first<{ count: number }>())!.count)
    const observations: Record<string, Observation[]> = { legacy: [], bsp: [] }
    for (const [profile, prefix] of [['legacy', '/api/v1'], ['bsp', '/api/v1/bsp']] as const) {
      const alias = await db.prepare("SELECT alias FROM entity_aliases WHERE entity_type='incident' AND entity_id='published'").first<{ alias: number }>()
      const routes = [
        { path: '/public/status', method: 'GET' },
        { path: '/public/layout', method: 'GET' },
        { path: '/public/incidents?limit=1', method: 'GET' },
        { path: `/public/incidents/${profile === 'bsp' ? alias!.alias : 'published'}`, method: 'GET' },
        { path: '/public/maintenances', method: 'GET' },
        { path: profile === 'legacy' ? '/admin/components' : '/admin/monitors', method: 'GET' },
        { path: '/admin/incidents', method: 'GET' },
        { path: '/admin/maintenance', method: 'GET' },
        { path: '/unsupported', method: 'GET' },
        { path: '/admin/incidents', method: 'POST', body: { title: `Matrix ${profile}`, body: 'Opening update', draft: true, notifySubscribers: false } },
      ]
      for (const [role, identity] of [['reader', viewer], ['operator', operator]] as const) {
        for (const route of routes) {
          const [pathname, query] = route.path.split('?')
          const variants = [
            { kind: 'canonical', path: route.path, method: route.method },
            { kind: 'slash', path: `${pathname}/${query ? `?${query}` : ''}`, method: route.method },
            { kind: 'wrong-method', path: route.path, method: route.method === 'GET' ? 'PUT' : 'GET' },
          ]
          for (const variant of variants) {
            const beforeAudit = await auditCount()
            const beforeIncidents = await incidentCount()
            const response = await request(`${prefix}${variant.path}`, identity, variant.method, variant.method === 'POST' ? route.body : variant.method === 'GET' ? undefined : {})
            const body = await response.text()
            const auditDelta = await auditCount() - beforeAudit
            const incidentDelta = await incidentCount() - beforeIncidents
            if (response.status >= 300) {
              expect(auditDelta).toBe(0)
              expect(incidentDelta).toBe(0)
            }
            const contentType = response.headers.get('content-type')
            if (variant.kind === 'canonical' && route.path === '/public/incidents?limit=1') {
              expect(response.status).toBe(200)
              const incidents = JSON.parse(body) as Array<{ title: string; updates: unknown[] }>
              expect(incidents.map(item => item.title)).toContain('Published incident')
              expect(incidents.map(item => item.title)).not.toContain('Draft incident')
              expect(incidents.find(item => item.title === 'No updates')?.updates).toEqual([])
            }
            if (variant.kind === 'canonical' && route.path === '/admin/incidents' && role === 'operator' && variant.method === 'GET') {
              expect(response.status).toBe(200)
              expect((JSON.parse(body) as Array<{ title: string }>).map(item => item.title)).toContain('Draft incident')
            }
            if (variant.kind === 'canonical' && route.method === 'POST' && role === 'operator') {
              expect(response.status).toBe(201)
              expect(auditDelta).toBe(1)
              expect(incidentDelta).toBe(1)
            }
            observations[profile]!.push({ role, kind: variant.kind, method: variant.method, path: `${prefix}${variant.path}`, status: response.status, location: response.headers.get('location'), contentType, body: responseBody(body, contentType), rawBody: responseRawBody(body, contentType), auditDelta, incidentDelta })
          }
        }
      }
    }
    activeDispatcher = await mf.getWorker('gateway')
    await page.goto('/admin/')
    await page.getByText('New incident', { exact: true }).click()
    const legacyForm = page.locator('details').filter({ hasText: 'New incident' })
    await legacyForm.getByLabel('Title').fill('Legacy browser draft')
    await legacyForm.getByLabel('Opening update').fill('Investigating')
    await legacyForm.getByRole('button', { name: 'Create draft' }).click()
    await expect(page.getByText('Draft created.')).toBeVisible()
    await page.waitForLoadState('networkidle')
    browserCalls['legacy-operator'] = [...new Set([...browserCalls['legacy-operator']!, ...seen])].sort()
    seen.length = 0
    activeDispatcher = await mf.getWorker('gateway-bsp')
    await page.goto('/admin/incidents')
    await page.getByRole('button', { name: /New Incident/ }).click()
    await page.getByPlaceholder('Service degradation').fill('BSP browser draft')
    await page.getByLabel('Opening update').fill('Investigating')
    await page.getByLabel('Save as draft (visible only here until published)').check()
    await page.getByRole('button', { name: 'Save as draft' }).click()
    await expect(page.getByText('BSP browser draft').first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    browserCalls['bsp-operator'] = [...new Set([...browserCalls['bsp-operator']!, ...seen])].sort()
    await writeCapture(process.env['COMPAT_WORKER_OUTPUT'], { schemaVersion: 1, revision: process.env['COMPAT_REVISION'] ?? 'unversioned', browserCalls: normalize(browserCalls), observations })
  } finally {
    await mf.dispose()
  }
})
