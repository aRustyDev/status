import assert from 'node:assert/strict'
import gatewayModule from '../index.ts'

const gateway = 'default' in gatewayModule ? gatewayModule.default as typeof gatewayModule : gatewayModule

const events: string[] = []
const original = console.log
console.log = (event: string) => { events.push(event) }
try {
  let projectionAvailable = true
  let role = 'viewer'
  let identityFailure = false
  let readerStatus: number | undefined
  const env = {
    API: { fetch: async () => { if (identityFailure) throw new Error('sentinel-secret'); return Response.json({ role }) } },
    STATUS_UI: { fetch: async () => new Response(null, { status: readerStatus ?? (projectionAvailable ? 200 : 503) }) },
    ADMIN_UI: { fetch: async () => new Response(null, { status: 200 }) },
    STATUS_API: { fetch: async () => new Response(null, { status: 200 }) },
    MONITORING_API: { fetch: async () => new Response(null, { status: 200 }) },
    UI_MODE: 'upstream',
  } as never
  const request = (path: string) => new Request(`https://example.test${path}?token=sentinel-secret`, { headers: { accept: 'text/html', authorization: 'Bearer sentinel-secret' } })
  assert.equal((await gateway.fetch(request('/private-sentinel'), env)).status, 200)
  projectionAvailable = false
  assert.equal((await gateway.fetch(request('/private-sentinel'), env)).status, 503)
  projectionAvailable = true
  assert.equal((await gateway.fetch(request('/private-sentinel'), env)).status, 200)
  assert.equal((await gateway.fetch(request('/admin/private-sentinel'), env)).status, 403)
  role = 'operator'
  assert.equal((await gateway.fetch(request('/admin/private-sentinel'), env)).status, 200)
  identityFailure = true
  await assert.rejects(gateway.fetch(request('/private-sentinel'), env))
  identityFailure = false
  assert.equal((await gateway.fetch(request('/private-sentinel'), env)).status, 200)
  readerStatus = 404
  assert.equal((await gateway.fetch(request('/private-sentinel'), env)).status, 404)
  readerStatus = undefined
  const parsed = events.map(event => JSON.parse(event))
  assert.deepEqual(parsed.map(({ target, outcome }) => [target, outcome]), [
    ['reader', 'success'], ['reader', 'error'], ['reader', 'success'], ['admin', 'denied'], ['admin', 'success'], ['reader', 'error'], ['reader', 'success'], ['reader', 'client_error'],
  ])
  for (const event of parsed) {
    assert.deepEqual(Object.keys(event).sort(), ['duration_ms', 'event', 'outcome', 'target'])
    assert.equal(event.event, 'gateway_request')
    assert.equal(typeof event.duration_ms, 'number')
    assert.ok(event.duration_ms >= 0)
  }
  assert.doesNotMatch(events.join('\n'), /sentinel|example\.test|Bearer/)
  console.log = () => { throw new Error('sink failure') }
  assert.equal((await gateway.fetch(request('/private-sentinel'), env)).status, 200)
  identityFailure = true
  await assert.rejects(gateway.fetch(request('/private-sentinel'), env), /sentinel-secret/)
} finally {
  console.log = original
}
