import { request } from '@playwright/test'
import { ADMIN, ADMIN_URL, API_URL, STATUS_URL, apiAs, createHttpMonitor, expect, ok, pageAs, setPublicLayout, test, waitUntilPublished } from './fixtures'

test('Node reader and operator exercise the incident routes', async ({ browser, adminApi }) => {
  const publicMonitor = await createHttpMonitor(adminApi, 'Compatibility public', `${API_URL}/health`)
  const internalMonitor = await createHttpMonitor(adminApi, 'Compatibility internal', `${API_URL}/health`)
  await setPublicLayout(adminApi, [publicMonitor.id], { incidents: true, maintenance: true })
  await waitUntilPublished({ [publicMonitor.id]: null })
  const published = await ok<{ id: number }>(adminApi.post('admin/incidents', { data: { title: 'Compatibility published', monitorIds: [publicMonitor.id], notifySubscribers: false } }))
  await ok(adminApi.post('admin/incidents', { data: { title: 'Compatibility draft', draft: true, notifySubscribers: false } }))
  await ok(adminApi.post('admin/incidents', { data: { title: 'Compatibility no links', notifySubscribers: false } }))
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
  reader.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/')) calls.push(new URL(req.url()).pathname) })
  const operator = await apiAs('operator')
  const operatorPage = await pageAs(browser, 'operator')
  try {
    await reader.goto(STATUS_URL)
    await expect(reader.getByText('Compatibility public').first()).toBeVisible()
    expect(calls).toContain('/api/v1/public/status')
    expect(calls).toContain('/api/v1/public/incidents')
    const status = await (await viewer.get('public/status')).json() as { monitors: Array<{ id: number }> }
    expect(status.monitors.map(monitor => monitor.id)).toContain(publicMonitor.id)
    expect(status.monitors.map(monitor => monitor.id)).not.toContain(internalMonitor.id)
    const incidents = await (await viewer.get('public/incidents')).json() as Array<{ title: string; updates: unknown[] }>
    expect(incidents.map(incident => incident.title)).toContain('Compatibility published')
    expect(incidents.map(incident => incident.title)).not.toContain('Compatibility draft')
    expect(incidents.find(incident => incident.title === 'Compatibility published')?.updates).toEqual([])
    expect((await viewer.get(`public/incidents/${published.id}`)).status()).toBe(200)
    expect((await operator.get('admin/incidents')).status()).toBe(200)
    const denied = await viewer.post('admin/incidents', { data: { title: 'Denied' }, headers: { 'X-CSRF-Token': csrf }, maxRedirects: 0 })
    expect(denied.status()).toBeGreaterThanOrEqual(400)
    await operatorPage.goto(`${ADMIN_URL}/incidents`)
    await expect(operatorPage.getByText('Compatibility draft').first()).toBeVisible()
  } finally {
    await ok(adminApi.put('admin/status-page-access', { data: { private: false } }))
    await operatorPage.context().close()
    await context.close()
    await viewer.dispose()
    await operator.dispose()
  }
})
