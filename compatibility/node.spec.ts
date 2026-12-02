import { request } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { assertBrowserReplay, normalize, responseBody, responseRawBody, writeCapture, type Observation } from './capture'
import { ADMIN, ADMIN_URL, API_URL, STATUS_URL, apiAs, expect, ok, pageAs, setPublicLayout, test, waitUntilPublished } from '../e2e/fixtures'

test('Node reader and operator exercise the incident routes', async ({ browser, adminApi }) => {
  const publicMonitor = await ok<{ id: number }>(adminApi.post('admin/monitors', { data: { name: 'Compatibility public', type: 'webhook', intervalSecs: 3600, config: {} } }))
  const internalMonitor = await ok<{ id: number }>(adminApi.post('admin/monitors', { data: { name: 'Compatibility internal', type: 'webhook', intervalSecs: 3600, config: {} } }))
  await setPublicLayout(adminApi, [publicMonitor.id], { incidents: true, maintenance: true })
  await waitUntilPublished({ [publicMonitor.id]: null })
  const published = await ok<{ id: number }>(adminApi.post('admin/incidents', { data: { title: 'Compatibility published', monitorIds: [publicMonitor.id], notifySubscribers: false } }))
  await ok(adminApi.post('admin/incidents', { data: { title: 'Compatibility draft', draft: true, notifySubscribers: false } }))
  await ok(adminApi.post(`admin/incidents/${published.id}/updates`, { data: { body: 'Investigating', status: 'investigating', notifySubscribers: false } }))
  await ok(adminApi.post('admin/incidents', { data: { title: 'Compatibility no links', notifySubscribers: false } }))
  await ok(adminApi.post('admin/incidents', { data: { title: 'Compatibility no updates', monitorIds: [publicMonitor.id], notifySubscribers: false } }))
  const seedDatabase = new DatabaseSync(join(process.env['E2E_DATA_DIR'] ?? '.e2e', 'db.sqlite'))
  seedDatabase.prepare('UPDATE incidents SET created_at = ?, updated_at = ?').run(1700000000000, 1700000000000)
  seedDatabase.close()
  const now = Date.now()
  await ok(adminApi.post('admin/maintenance', { data: { name: 'Compatibility past', startsAt: now - 7200000, endsAt: now - 3600000, monitorIds: [], notifySubscribers: false } }))
  const created = await ok<{ temporaryPassword: string }>(adminApi.post('admin/users', { data: { email: 'compatibility-viewer@example.test', role: 'viewer', currentPassword: ADMIN.password } }))
  await ok(adminApi.put('admin/status-page-access', { data: { private: true } }))
  const viewer = await request.newContext({ baseURL: `${API_URL}/api/v1/` })
  const login = await viewer.post('auth/login', { data: { email: 'compatibility-viewer@example.test', password: created.temporaryPassword } })
  expect(login.ok()).toBeTruthy()
  const csrf = (await viewer.storageState()).cookies.find(cookie => cookie.name === 'bsp_csrf')!.value
  const changed = await viewer.post('auth/change-password', { data: { newPassword: 'compatibility-viewer-password' }, headers: { 'X-CSRF-Token': csrf } })
  expect(changed.ok()).toBeTruthy()
  const context = await browser.newContext({ storageState: await viewer.storageState() })
  const reader = await context.newPage()
  const calls: string[] = []
  reader.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/')) calls.push(`${req.method()} ${new URL(req.url()).pathname}${new URL(req.url()).search}`) })
  const operator = await apiAs('operator')
  const operatorPage = await pageAs(browser, 'operator')
  try {
    await reader.goto(STATUS_URL)
    await expect(reader.getByText('Compatibility public').first()).toBeVisible()
    expect(calls).toContain('GET /api/v1/public/status')
    expect(calls.some(call => call.startsWith('GET /api/v1/public/incidents'))).toBe(true)
    const status = await (await viewer.get('public/status')).json() as { monitors: Array<{ id: number }> }
    expect(status.monitors.map(monitor => monitor.id)).toContain(publicMonitor.id)
    expect(status.monitors.map(monitor => monitor.id)).not.toContain(internalMonitor.id)
    const incidents = await (await viewer.get('public/incidents')).json() as Array<{ title: string; updates: unknown[] }>
    expect(incidents.map(incident => incident.title)).toContain('Compatibility published')
    expect(incidents.map(incident => incident.title)).not.toContain('Compatibility draft')
    expect(incidents.find(incident => incident.title === 'Compatibility no updates')?.updates).toEqual([])
    expect((await viewer.get(`public/incidents/${published.id}`)).status()).toBe(200)
    expect((await operator.get('admin/incidents')).status()).toBe(200)
    const denied = await viewer.post('admin/incidents', { data: { title: 'Denied' }, headers: { 'X-CSRF-Token': csrf }, maxRedirects: 0 })
    expect(denied.status()).toBeGreaterThanOrEqual(400)
    const operatorCalls: string[] = []
    operatorPage.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/')) operatorCalls.push(`${req.method()} ${new URL(req.url()).pathname}${new URL(req.url()).search}`) })
    await operatorPage.goto(`${ADMIN_URL}/incidents`)
    await expect(operatorPage.getByText('Compatibility draft').first()).toBeVisible()
    await operatorPage.goto(`${ADMIN_URL}/maintenance`)
    await operatorPage.getByRole('button', { name: /^past/ }).click()
    await expect(operatorPage.getByText('Compatibility past').first()).toBeVisible()
    const database = new DatabaseSync(join(process.env['E2E_DATA_DIR'] ?? '.e2e', 'db.sqlite'), { readOnly: true })
    try {
      const count = (table: string) => Number((database.prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count)
      const observations: Observation[] = []
      const routes = [
        { path: '/public/status', method: 'GET' },
        { path: '/public/layout', method: 'GET' },
        { path: '/public/incidents?limit=1', method: 'GET' },
        { path: '/public/incidents?limit=20', method: 'GET' },
        { path: '/public/access', method: 'GET' },
        { path: '/public/locales', method: 'GET' },
        { path: '/public/locales/en', method: 'GET' },
        { path: '/public/subscriptions/options', method: 'GET' },
        { path: '/admin/incident-templates', method: 'GET' },
        { path: '/admin/subscribers/settings', method: 'GET' },
        { path: '/auth/session', method: 'GET' },
        { path: '/setup/status', method: 'GET' },
        { path: `/public/incidents/${published.id}`, method: 'GET' },
        { path: '/public/maintenances', method: 'GET' },
        { path: '/admin/monitors', method: 'GET' },
        { path: '/admin/incidents', method: 'GET' },
        { path: '/admin/maintenance', method: 'GET' },
        { path: '/unsupported', method: 'GET' },
        { path: '/admin/incidents', method: 'POST', body: { title: 'Compatibility matrix create', draft: true, notifySubscribers: false } },
      ]
      for (const [role, client, csrfToken] of [['reader', viewer, csrf], ['operator', operator, '']] as const) {
        for (const route of routes) {
          const [pathname, query] = route.path.split('?')
          const variants = [
            { kind: 'canonical', path: route.path, method: route.method },
            { kind: 'slash', path: `${pathname}/${query ? `?${query}` : ''}`, method: route.method },
            { kind: 'wrong-method', path: route.path, method: route.method === 'GET' ? 'PUT' : 'GET' },
          ]
          for (const variant of variants) {
            const beforeAudit = count('audit_log')
            const beforeIncidents = count('incidents')
            const response = await client.fetch(variant.path.slice(1), {
              method: variant.method,
              maxRedirects: 0,
              ...(variant.method === 'POST' ? { data: route.body } : {}),
              ...(csrfToken ? { headers: { 'X-CSRF-Token': csrfToken } } : {}),
            })
            if (response.ok() && variant.method === 'POST') {
              await expect.poll(() => count('audit_log')).toBeGreaterThan(beforeAudit)
            }
            const auditDelta = count('audit_log') - beforeAudit
            const incidentDelta = count('incidents') - beforeIncidents
            if (response.status() >= 300) {
              expect(auditDelta).toBe(0)
              expect(incidentDelta).toBe(0)
            }
            const contentType = response.headers()['content-type'] ?? null
            const bodyText = await response.text()
            observations.push({ role, kind: variant.kind, method: variant.method, path: `/api/v1${variant.path}`, status: response.status(), location: response.headers()['location'] ?? null, contentType, body: responseBody(bodyText, contentType), rawBody: responseRawBody(bodyText, contentType), auditDelta, incidentDelta })
          }
        }
      }
      await operatorPage.goto(`${ADMIN_URL}/incidents`)
      await operatorPage.getByRole('button', { name: /New Incident/ }).click()
      await operatorPage.getByPlaceholder('Service degradation').fill('Compatibility browser draft')
      await operatorPage.getByLabel('Save as draft (visible only here until published)').check()
      await operatorPage.getByRole('button', { name: 'Create Incident' }).click()
      await expect(operatorPage.getByText('Compatibility browser draft').first()).toBeVisible()
      expect(operatorCalls).toContain('POST /api/v1/admin/incidents')
      assertBrowserReplay(calls, observations, 'reader', ['GET /api/v1/public/events'])
      assertBrowserReplay(operatorCalls, observations, 'operator')
      await writeCapture(process.env['COMPAT_NODE_OUTPUT'], { schemaVersion: 1, revision: process.env['COMPAT_REVISION'] ?? 'unversioned', browserCalls: normalize({ reader: [...new Set(calls)].sort(), operator: [...new Set(operatorCalls)].sort() }), observations })
    } finally {
      database.close()
    }
  } finally {
    await ok(adminApi.put('admin/status-page-access', { data: { private: false } }))
    await operatorPage.context().close()
    await context.close()
    await viewer.dispose()
    await operator.dispose()
  }
})
