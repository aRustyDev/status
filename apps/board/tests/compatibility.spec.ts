import { test, expect } from '@playwright/test'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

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
  const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [
      { name: 'gateway', modules: true, script: gateway, compatibilityDate: '2026-11-23', bindings: { UI_MODE: 'legacy' }, serviceBindings: { API: 'api', STATUS_API: 'status', MONITORING_API: 'monitoring', STATUS_UI: assets, ADMIN_UI: assets } },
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
    await db.prepare('INSERT INTO incident_updates (id,incident_id,body,status,posted_at) VALUES (?,?,?,?,?)').bind('update', 'published', 'Investigating', 'investigating', now).run()
    await db.prepare('INSERT INTO maintenance (id,name,starts_at,ends_at,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind('past', 'Past maintenance', now - 7200000, now - 3600000, now, now).run()
    const request = (path: string, identity: string, method = 'GET', body?: object) => mf.dispatchFetch(`http://board.test${path}`, { method, headers: { 'cf-access-jwt-assertion': identity, origin: 'http://board.test', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' })
    expect((await request('/api/v1/auth/me', operator)).status).toBe(200)
    await db.prepare("UPDATE users SET role='operator' WHERE subject='compatibility-operator'").run()
    expect((await request('/api/v1/auth/me', viewer)).status).toBe(200)
    let currentToken = viewer
    const seen: string[] = []
    await page.route('http://board.test/**', async route => {
      const req = route.request()
      if (new URL(req.url()).pathname.startsWith('/api/')) seen.push(new URL(req.url()).pathname)
      const response = await mf.dispatchFetch(req.url(), { method: req.method(), headers: { ...req.headers(), 'cf-access-jwt-assertion': currentToken }, body: req.postDataBuffer() ?? undefined, redirect: 'manual' })
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) })
    })
    await page.goto('/')
    await expect(page.getByText('Public service').first()).toBeVisible()
    expect(seen).toContain('/api/v1/public/status')
    expect(seen).toContain('/api/v1/public/incidents')
    expect(seen).toContain('/api/v1/public/maintenances')
    currentToken = operator
    await page.goto('/admin/')
    await expect(page.getByRole('heading', { name: 'Manage status' })).toBeVisible()
    expect(seen).toContain('/api/v1/admin/incidents')
    expect(seen).toContain('/api/v1/admin/maintenance')
    const incidentCount = async () => Number((await db.prepare('SELECT count(*) AS count FROM incidents').first<{ count: number }>())!.count)
    const auditCount = async () => Number((await db.prepare('SELECT count(*) AS count FROM audit_events').first<{ count: number }>())!.count)
    for (const prefix of ['/api/v1', '/api/v1/bsp']) {
      const read = await request(`${prefix}/public/incidents`, viewer)
      expect(read.status).toBe(200)
      const incidents = await read.json() as Array<{ title: string; updates: unknown[] }>
      expect(incidents.map(item => item.title)).toContain('Published incident')
      expect(incidents.map(item => item.title)).not.toContain('Draft incident')
      expect(incidents.find(item => item.title === 'No updates')?.updates).toEqual([])
      expect((await request(`${prefix}/admin/incidents`, operator)).status).toBe(200)
      const before = await auditCount()
      const incidentsBefore = await incidentCount()
      const denied = await request(`${prefix}/admin/incidents`, viewer, 'POST', { title: 'Denied', body: 'Denied', draft: true })
      expect(denied.status).toBeGreaterThanOrEqual(400)
      expect(await auditCount()).toBe(before)
      expect(await incidentCount()).toBe(incidentsBefore)
      for (const [path, method] of [[`${prefix}/public/incidents/`, 'GET'], [`${prefix}/public/incidents`, 'POST'], [`${prefix}/admin/incidents`, 'PUT'], [`${prefix}/unsupported`, 'GET']] as const) {
        const response = await request(path, operator, method, method === 'GET' ? undefined : {})
        expect(response.status).toBeGreaterThanOrEqual(400)
        expect(response.headers.get('location')).toBeNull()
        expect(await auditCount()).toBe(before)
        expect(await incidentCount()).toBe(incidentsBefore)
      }
    }
  } finally {
    await mf.dispose()
  }
})
