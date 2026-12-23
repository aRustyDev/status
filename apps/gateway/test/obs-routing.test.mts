import assert from 'node:assert/strict'
import test from 'node:test'
import gatewayModule from '../index.ts'
import dispatcherModule from '../preview-dispatcher.ts'

const gateway = 'default' in gatewayModule ? gatewayModule.default as typeof gatewayModule : gatewayModule
const dispatcher = 'default' in dispatcherModule ? dispatcherModule.default as typeof dispatcherModule : dispatcherModule

test('protected routing stays isolated through denial, outage and recovery', async () => {
  const key = 'a'.repeat(24)
  const selector = `branch-${key}`
  const revision = 'b'.repeat(40)
  const binding = `PREVIEW_BRANCH_${key.toUpperCase()}_${revision.toUpperCase()}`
  const journal: string[] = []
  const events: string[] = []
  let identityAllowed = true
  let enabled = true
  let missing = false
  let fault = false
  const originalLog = console.log
  const flags = {
    getBooleanDetails: async () => ({ value: enabled }),
    getObjectDetails: async () => missing
      ? { errorCode: 'FLAG_NOT_FOUND', value: {} }
      : { value: { selector, release: revision } },
  }
  const destination = { fetch: async (request: Request) => {
    journal.push('variant')
    assert.equal(request.headers.get('CF-Access-Client-Secret'), null)
    assert.equal(request.headers.get('X-Status-Preview-Release'), revision)
    if (fault) throw new Error('private-sentinel')
    return new Response('variant')
  } }
  const api = { fetch: async (request: Request) => {
    journal.push('identity')
    assert.equal(request.headers.get('CF-Access-Client-Secret'), null)
    return new Response('{}', { status: identityAllowed ? 200 : 401 })
  } }
  const selected = { fetch: (request: Request) => dispatcher.fetch(request, { FLAGS: flags, [binding]: destination } as never) }
  const env = { API: api, STATUS_API: { fetch: async () => { journal.push('baseline'); return new Response('baseline') } }, PREVIEW_DISPATCHER: selected } as never
  const request = (value?: string) => new Request('https://local.test/api/v1/public/status?secret=private-sentinel', {
    headers: { ...(value === undefined ? {} : { 'X-Status-Preview': value }), 'CF-Access-Client-Secret': 'private-sentinel', 'X-Status-Preview-Release': 'forged' },
  })
  try {
    console.log = (event: string) => { events.push(event) }
    assert.equal(await (await gateway.fetch(request(), env)).text(), 'baseline')
    assert.equal(await (await gateway.fetch(request(selector), env)).text(), 'variant')
    let calls = journal.filter(item => item === 'variant').length
    assert.equal((await gateway.fetch(request('branch-bad'), env)).status, 400)
    identityAllowed = false
    assert.equal((await gateway.fetch(request(selector), env)).status, 401)
    identityAllowed = true
    missing = true
    assert.equal((await gateway.fetch(request(selector), env)).status, 404)
    missing = false
    enabled = false
    assert.equal((await gateway.fetch(request(selector), env)).status, 503)
    enabled = true
    assert.equal(journal.filter(item => item === 'variant').length, calls)
    assert.equal(journal.filter(item => item === 'baseline').length, 1)
    fault = true
    assert.equal((await gateway.fetch(request(selector), env)).status, 503)
    fault = false
    const recovered = await gateway.fetch(request(selector), env)
    assert.equal(await recovered.text(), 'variant')
    assert.equal(recovered.headers.get('X-Status-Preview-Commit'), revision)
    calls += 2
    assert.equal(journal.filter(item => item === 'variant').length, calls)
    assert.equal(journal.filter(item => item === 'baseline').length, 1)
    const parsed = events.map(value => JSON.parse(value))
    assert.deepEqual(parsed.map(value => value.outcome), ['success', 'success', 'client_error', 'denied', 'client_error', 'error', 'error', 'success'])
    for (const event of parsed) {
      assert.deepEqual(Object.keys(event).sort(), ['duration_ms', 'event', 'outcome', 'target'])
      assert.equal(event.event, 'gateway_request')
      assert.ok(Number.isFinite(event.duration_ms) && event.duration_ms >= 0)
    }
    assert.doesNotMatch(events.join('\n'), /private-sentinel|local\.test|branch-|forged/)
    console.log = () => { throw new Error('sink unavailable') }
    assert.equal((await gateway.fetch(request(selector), env)).status, 200)
    identityAllowed = false
    assert.equal((await gateway.fetch(request(selector), env)).status, 401)
  } finally {
    console.log = originalLog
  }
})
