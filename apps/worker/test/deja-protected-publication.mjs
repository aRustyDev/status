import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { log as print } from 'node:console'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import { build } from 'esbuild'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { createAetherspriteFixture } from './deja-aethersprite-fixture.mjs'

const inert = process.argv.includes('--inert-outbox')
if (inert && process.env.DEJA_FIXTURE_TRANSPORT) throw new Error('Inert fixture forbids transport')
const root = fileURLToPath(new URL('../../..', import.meta.url))
const manifest = JSON.parse(await readFile(join(root, '.github/previews.yml'), 'utf8'))
const date = manifest.compatibilityDate
const origin = 'https://deja.example.test'
const issuer = 'https://deja-bootstrap.cloudflareaccess.com'
const audience = 'deja-local-bootstrap'
const board = '/api/v1/public/incidents'
const admin = '/api/v1/admin/incidents'
const names = ['bootstrap', 'operator', 'viewer', 'recovery']
const keys = await generateKeyPair('RS256', { extractable: true })
const jwk = { ...await exportJWK(keys.publicKey), kid: 'local', use: 'sig', alg: 'RS256' }
const tokens = Object.fromEntries(await Promise.all(names.map(async role => [
  role,
  await new SignJWT({ email: role + '@example.test' })
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer)
    .setAudience(audience).setSubject(role).setIssuedAt()
    .setExpirationTime('5m').sign(keys.privateKey),
])))

// Valid signature and issuer, deliberately scoped to a different application.
tokens.otherAudience = await new SignJWT({ email: 'viewer@example.test' })
  .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer)
  .setAudience(audience + '-other').setSubject('viewer').setIssuedAt()
  .setExpirationTime('5m').sign(keys.privateKey)

async function bundle(entry) {
  const result = await build({
    entryPoints: [join(root, 'apps/gateway', entry)], bundle: true, write: false,
    format: 'esm', platform: 'browser', conditions: ['workerd', 'worker', 'browser'],
  })
  return result.outputFiles[0].text
}
const [gateway, api, assets] = await Promise.all(['index.ts', 'api.ts', 'assets.ts'].map(bundle))
const digests = { gateway, api, assets }
for (const name of Object.keys(digests)) {
  digests[name] = createHash('sha256').update(digests[name]).digest('hex')
}

const fixture = await mkdtemp(join(tmpdir(), 'deja-protected-publication-'))
const databaseId = randomUUID()
const config = join(fixture, 'wrangler.json')
const migrations = join(root, manifest.database.migrations)
const assetDirectory = name => join(root, 'apps', name, 'dist')
const blockedEgress = request => {
  throw new Error('Unexpected fixture egress to ' + new URL(request.url).hostname)
}
const keySource = async request => {
  assert.equal(request.url, issuer + '/cdn-cgi/access/certs')
  return globalThis.Response.json({ keys: [jwk] })
}
const common = { modules: true, compatibilityDate: date }

// Only Miniflare loads this wrapper. Hash the original bundles and collect
// allowlisted fields across the actual gateway -> operations service binding.
const samples = []
let projectionReached
let projectionRelease
let projectionReady
let projectionContinue
function armProjectionBarrier() {
  projectionReady = new Promise(resolve => { projectionReached = resolve })
  projectionContinue = new Promise(resolve => { projectionRelease = resolve })
}
async function holdProjection() {
  projectionReached()
  await projectionContinue
  return new globalThis.Response(null, { status: 204 })
}
function measured(component, script) {
  const wrapper = `
    import worker from './bundle.mjs'
    export default {
      ...worker,
      async fetch(request, env, ctx) {
        if ('${component}' === 'gateway' && env.FIXTURE_READ_ONLY === '1' &&
            !['GET','HEAD'].includes(request.method)) {
          return new Response(null, { status:405, headers:{'Cache-Control':'no-store'} })
        }
        const id = request.headers.get('X-Fixture-Trace')
        if (!id) {
          const response = await worker.fetch(request, env, ctx)
          if ('${component}' === 'gateway' && request.headers.get('X-Fixture-Hold-Projection') === '1') {
            await env.FIXTURE_BARRIER.fetch('https://barrier.invalid/')
          }
          return response
        }
        const start = performance.now()
        const response = await worker.fetch(request, env, ctx)
        // Withhold the worker's successful reply at the client boundary.
        if ('${component}' === 'gateway' && response.status === 200 &&
            request.headers.get('X-Fixture-Lose-Reply') === '1') {
          await response.body?.cancel()
          return new Response(null, {status: 502, headers:{'Cache-Control':'no-store'}})
        }
        await env.FIXTURE_SAMPLE.fetch('https://sample.invalid/', {
          method: 'POST',
          body: JSON.stringify({
            id, component: '${component}', bundle: '${digests[component]}',
            status: response.status, elapsedMs: performance.now() - start,
          }),
        })
        return response
      },
    }`
  return {
    modules: [
      { type: 'ESModule', path: 'instrumented.mjs', contents: wrapper },
      { type: 'ESModule', path: 'bundle.mjs', contents: script },
    ],
  }
}
async function collect(request) {
  samples.push(await request.json())
  return new globalThis.Response(null, { status: 204 })
}
let transport
const vaultKey = randomBytes(32).toString('hex')
function start(environment = 'local', readOnly = false) {
  const apiWorker = scope => {
    const withTransport = scope === 'operations' && transport
    return {
      ...common, name: scope, ...(scope === 'monitoring' ? { script: api } : measured('api', api)),
      d1Databases: { DB: databaseId },
      bindings: {
        API_SCOPE: scope, ACCESS_TEAM_DOMAIN: new URL(issuer).hostname,
        ACCESS_AUD: audience, GATUS_REQUIRED: 'false', ENDPOINTS: '[]', DEPLOYMENT_ENVIRONMENT: environment,
        ...(inert && scope === 'operations' && { LOCAL_PUBLICATION_OUTBOX_ONLY: 'true' }),
        ...(withTransport && {
          LOCAL_AETHERSPRITE_APPLICATION_ID: transport.app, LOCAL_AETHERSPRITE_TOKEN: transport.token,
          ...(environment === 'local' && {
            CHANNELS_READY: 'true', VAULT_ENCRYPTION_KEY: vaultKey,
            CHANNEL_ENDPOINTS: JSON.stringify([{ id: 'local-alert', name: 'Local alert', url: transport.alertUrl,
              binding: 'LOCAL_ALERT', serviceId: 'local-alert-fixture' }]),
          }),
        }),
      },
      outboundService: keySource,
      ...(scope !== 'monitoring' && { serviceBindings: {
        FIXTURE_SAMPLE: collect,
        ...(withTransport && { LOCAL_AETHERSPRITE: transport.producerBinding, LOCAL_ALERT: transport.alertBinding }),
      } }),
    }
  }
  const uiWorker = name => ({
    ...common, name: name + '-ui', ...measured('assets', assets), outboundService: blockedEgress,
    serviceBindings: { FIXTURE_SAMPLE: collect },
    assets: { directory: assetDirectory(name), binding: 'ASSETS', run_worker_first: true, routerConfig: { has_user_worker: true } },
  })
  return new Miniflare(convertV4MiniflareOptions({
    cf: false, host: '127.0.0.1', port: 0, resourcePersistencePath: join(fixture, 'v3'),
    workers: [{
      ...common, name: 'gateway', ...measured('gateway', gateway), outboundService: blockedEgress,
      bindings: { UI_MODE: 'bsp', FIXTURE_READ_ONLY: readOnly ? '1' : '0' },
      serviceBindings: {
        FIXTURE_SAMPLE: collect, FIXTURE_BARRIER: holdProjection, API: 'operations', STATUS_API: 'status', MONITORING_API: 'monitoring',
        ADMIN_UI: 'admin-ui', STATUS_UI: 'status-ui',
      },
    }, ...['operations', 'status', 'monitoring'].map(apiWorker), ...['admin', 'status'].map(uiWorker)],
  }))
}

let runtime
async function request(path, expected, { role, raw, key, actor, requestOrigin = origin, accept, method, trace, selector, holdProjection = false, loseReply = false } = {}) {
  const headers = new globalThis.Headers()
  if (loseReply) headers.set('X-Fixture-Lose-Reply', '1')
  if (trace) headers.set('X-Fixture-Trace', trace)
  if (holdProjection) headers.set('X-Fixture-Hold-Projection', '1')
  if (selector) headers.set('X-Status-Preview', selector)
  if (role) headers.set('Cf-Access-Jwt-Assertion', tokens[role])
  if (accept) headers.set('Accept', accept)
  if (raw !== undefined) {
    headers.set('Origin', requestOrigin)
    headers.set('Content-Type', 'application/json')
  }
  if (key) {
    headers.set('Idempotency-Key', key)
    headers.set('Idempotency-Actor', actor)
  }
  const response = await runtime.dispatchFetch(origin + path, {
    headers, body: raw, method: method ?? (raw === undefined ? 'GET' : 'POST'), redirect: 'manual',
  })
  const body = await response.text()
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  // Concurrent callers cannot predict which one wins. Check the complete
  // status set at the call site without printing user IDs or response bodies.
  if (Array.isArray(expected)) {
    assert.ok(expected.includes(response.status), 'unexpected concurrent mutation status '+response.status)
    return response.status
  }
  assert.equal(response.status, expected, 'unexpected local fixture response')
  return response.headers.get('Content-Type')?.includes('application/json') ? JSON.parse(body) : body
}
const log = (check, details = {}) => print(JSON.stringify({ check, ...details }))
const key = () => Date.now() + '.' + randomUUID()

async function exercise() {
  if (process.env.DEJA_FIXTURE_TRANSPORT) {
    transport = await createAetherspriteFixture({
      source: process.env.DEJA_FIXTURE_TRANSPORT, port: process.env.DEJA_FIXTURE_PORT,
      password: process.env.DEJA_FIXTURE_PASSWORD,
    })
  }
  for (const name of ['admin', 'status']) await access(join(assetDirectory(name), 'index.html'))
  await writeFile(config, JSON.stringify({
    name: 'deja-local-bootstrap', compatibility_date: date, send_metrics: false,
    d1_databases: [{ binding: 'DB', database_name: 'deja-local-bootstrap', database_id: databaseId, migrations_dir: migrations }],
  }), { mode: 0o600 })
  execFileSync('npm', ['exec', '-w', '@status/worker', '--offline', '--', 'wrangler',
    'd1', 'migrations', 'apply', 'DB', '--local', '--force', '--config', config, '--persist-to', fixture], {
    cwd: root, stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, CLOUDFLARE_CF_FETCH_ENABLED: 'false', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(fixture, 'wrangler.log') },
  })

  runtime = start()
  let db = await runtime.getD1Database('DB', 'operations')
  const ledger = await db.prepare('SELECT name FROM d1_migrations ORDER BY name').all()
  assert.deepEqual(ledger.results.map(row => row.name), (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort())
  log('fresh-bootstrap', {
    base: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    bundles: digests, migrations: ledger.results.length,
  })

  const users = {}
  for (const name of names) {
    const user = await request('/api/v1/auth/me', 200, { role: name })
    assert.equal(user.role, 'viewer')
    users[name] = user
  }
  // The first administrator is established once via the documented control-plane
  // bootstrap. Ordinary operator provisioning then goes through the app.
  const elevated = await db.prepare("UPDATE users SET role='admin', version=version+1 WHERE id=? AND subject=? AND issuer=? AND version=?")
    .bind(users.bootstrap.id, 'bootstrap', issuer, users.bootstrap.version).run()
  assert.equal(elevated.meta.changes, 1)
  await request('/api/v1/admin/users/' + users.operator.id, 200, {
    role: 'bootstrap', method: 'PATCH', raw: JSON.stringify({ role: 'operator', version: users.operator.version }),
  })
  const operator = await request('/api/v1/auth/me', 200, { role: 'operator' })
  assert.equal(operator.role, 'operator')
  // A second local principal can verify the failed write but cannot borrow
  // the publisher's receipt. Neither principal has control-plane authority.
  await request('/api/v1/admin/users/' + users.recovery.id, 200, {
    role: 'bootstrap', method: 'PATCH', raw: JSON.stringify({ role: 'operator', version: users.recovery.version }),
  })
  const recovery = await request('/api/v1/auth/me', 200, { role: 'recovery' })
  assert.equal(recovery.role, 'operator')
  assert.notEqual(recovery.id, operator.id)
  const boardHtml = await request('/', 200, { role: 'viewer', accept: 'text/html' })
  assert.equal(boardHtml, await readFile(join(assetDirectory('status'), 'index.html'), 'utf8'))
  await request('/admin', 308, { role: 'operator', accept: 'text/html' })
  const adminHtml = await request('/admin/', 200, { role: 'operator', accept: 'text/html' })
  assert.equal(adminHtml, await readFile(join(assetDirectory('admin'), 'index.html'), 'utf8'))
  const adminModule = /<script[^>]+src="([^"]+)"/.exec(adminHtml)?.[1]
  assert.match(adminModule, /^\/admin\/assets\//)
  const statusModule = /<script[^>]+src="([^"]+)"/.exec(boardHtml)?.[1]
  assert.match(statusModule, /^\/assets\//)
  // Exercise the actual generated resources through Access, including cacheable
  // asset paths. A fallback HTML response must never count as a served module.
  for (const role of [undefined, 'viewer', 'operator', 'bootstrap']) {
    const boardStatus = role ? 200 : 401
    const adminStatus = !role ? 401 : role === 'viewer' ? 403 : 200
    const page = await request('/', boardStatus, { role, accept: 'text/html' })
    const panel = await request('/admin/', adminStatus, { role, accept: 'text/html' })
    const script = await request(statusModule, boardStatus, { role })
    const privileged = await request(adminModule, adminStatus, { role })
    if (role) {
      assert.equal(page, boardHtml)
      assert.equal(script, await readFile(join(assetDirectory('status'), statusModule), 'utf8'))
    }
    if (adminStatus === 200) {
      assert.equal(panel, adminHtml)
      assert.equal(privileged, await readFile(join(assetDirectory('admin'), adminModule.slice('/admin'.length)), 'utf8'))
    }
    await request('/admin/assets/missing.js', adminStatus === 200 ? 404 : adminStatus, { role })
    await request('/api/v1/admin/users', !role ? 401 : role === 'bootstrap' ? 200 : 403, { role })
  }
  log('access-matrix', { roles: 4, checksPerRole: 6 })
  await request('/api/no-such-route', 404, { role: 'operator' })
  await request(board, 401)
  assert.deepEqual(await request(board, 200, { role: 'viewer' }), [])

  const mutation = { role: 'operator', actor: operator.id }
  const draftBody = JSON.stringify({ title: 'Synthetic publication', body: 'Isolated bootstrap witness', impact: 'minor', componentIds: [] })
  const draft = await request(admin, 201, { ...mutation, raw: draftBody, key: key() })
  assert.equal(draft.draft, true)
  const publish = admin + '/' + draft.id + '/publish'
  const outbox = async (database = db) => (await database.prepare(
    'SELECT * FROM incident_publication_outbox ORDER BY event_id').all()).results
  const state = async () => ({
    outbox: await outbox(),
    row: await db.prepare('SELECT draft,version FROM incidents WHERE id=?').bind(draft.id).first(),
    audit: (await db.prepare("SELECT action,actor_email FROM audit_events WHERE entity_id=? ORDER BY rowid").bind(draft.id).all()).results,
    receipts: (await db.prepare('SELECT status,result_version FROM mutation_receipts WHERE result_id=? ORDER BY result_version').bind(draft.id).all()).results,
    receiptCount: (await db.prepare('SELECT count(*) AS count FROM mutation_receipts').first()).count,
  })
  const draftState = await state()
  assert.deepEqual(draftState.row, { draft: 1, version: 1 })
  assert.deepEqual(await request(board, 200, { role: 'viewer' }), [])
  const raw = '{"version":1}'
  await request(publish, 401, { raw, key: key(), actor: operator.id })
  await request(publish, 403, { role: 'viewer', raw, key: key(), actor: operator.id })
  assert.deepEqual(await state(), draftState)
  await request(publish, 403, { ...mutation, raw, key: key(), requestOrigin: 'https://other.example.test' })
  await request(publish, 409, { ...mutation, raw: '{"version":2}', key: key() })
  // A second operator must not borrow the publisher's actor identity, and a
  // stale request under its own identity must not alter the draft either.
  await request(publish, 403, { role: 'recovery', actor: operator.id, raw, key: key() })
  await request(publish, 409, { role: 'recovery', actor: recovery.id, raw: '{"version":2}', key: key() })
  assert.deepEqual(await state(), draftState)
  assert.deepEqual(await request(board, 200, { role: 'viewer' }), [])
  log('distinct-actor-d1-guards', { borrowed: 403, stale: 409, visible: 0, outboundEvents: 0 })
  log('access-origin-draft-and-stale')

  const publishKey = key()
  const publishRequest = { ...mutation, raw, key: publishKey }
  await db.prepare("CREATE TRIGGER fixture_reject_publish BEFORE INSERT ON audit_events WHEN NEW.action='publish' BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END").run()
  const traceIds = new Set()
  async function observeBatch(attempts) {
    assert.equal(samples.length, 0)
    const requests = attempts.map(([expected, attempt]) => {
      const trace = randomUUID()
      assert(!traceIds.has(trace))
      traceIds.add(trace)
      return { expected, trace, attempt }
    })
    const responses = await Promise.all(requests.map(({ expected, trace, attempt }) =>
      request(publish, expected, { ...attempt, trace })))
    // Spans from different calls can interleave. Validate the exact pair and
    // field allowlist for each request before emitting any of its samples.
    assert.equal(samples.length, requests.length * 2)
    for (const { expected, trace } of requests) {
      const pair = samples.filter(row => row.id === trace)
      assert.deepEqual(pair.map(row => row.component), ['api', 'gateway'])
      for (const row of pair) {
        assert.ok(Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0)
        assert.deepEqual(row, {
          id: trace, component: row.component, bundle: digests[row.component], status: expected, elapsedMs: row.elapsedMs,
        })
        log('local-publication-span', row)
      }
    }
    samples.length = 0
    return responses
  }
  async function observePublish(expected, attempt = publishRequest) {
    return (await observeBatch([[expected, attempt]]))[0]
  }
  async function competingReplays() {
    const [replayed] = await observeBatch([
      [200, publishRequest],
      [409, { ...publishRequest, raw: '{ "version":1 }' }],
      [403, { ...publishRequest, role: 'recovery' }],
    ])
    assert.deepEqual(replayed, { id: draft.id, version: 2 })
  }
  await observePublish(500)
  await observePublish(403, { ...publishRequest, role: 'recovery' })
  assert.deepEqual(await request(board, 200, { role: 'recovery' }), [])
  assert.deepEqual(await state(), draftState)
  assert.deepEqual(await request(board, 200, { role: 'viewer' }), [])
  if (!transport) {
    // The failed transaction leaves no intent for a disabled relay to pick up.
    const beforeTick = await state()
    const operations = await runtime.getWorker('operations')
    assert.equal((await operations.scheduled({ cron: '* * * * *' })).outcome, 'ok')
    assert.deepEqual(await state(), beforeTick)
    assert.deepEqual(await outbox(), [])
    log('failed-publication-disabled-relay-tick', { pending: 0, outboundEvents: 0 })
  }
  if (!transport) {
    // Exercise the failure boundary across a complete local runtime replacement.
    // The injected fault must still be active until explicitly removed.
    await runtime.dispose()
    runtime = start()
    db = await runtime.getD1Database('DB', 'operations')
    assert.deepEqual(await state(), draftState)
    await observePublish(500)
    await observePublish(403, { ...publishRequest, role: 'recovery' })
    assert.deepEqual(await state(), draftState)
    assert.deepEqual(await request(board, 200, { role: 'viewer' }), [])
    assert.deepEqual(await outbox(), [])
    log('rollback-restart-under-fault', { visible: 0, outboundEvents: 0 })
  }
  await db.prepare('DROP TRIGGER fixture_reject_publish').run()
  if (transport || inert) {
    await db.prepare("CREATE TRIGGER fixture_reject_outbox BEFORE INSERT ON incident_publication_outbox BEGIN SELECT RAISE(ABORT, 'synthetic outbox failure'); END").run()
    await request(publish, 500, publishRequest)
    assert.deepEqual(await state(), draftState)
    await db.prepare('DROP TRIGGER fixture_reject_outbox').run()
    log('outbox-failure-rolls-back-publication')
  }
  if (!transport) {
    // Fail at the final receipt write, after the incident and audit changes.
    await db.prepare("CREATE TRIGGER fixture_reject_receipt AFTER UPDATE OF result_version ON mutation_receipts WHEN OLD.status=0 AND NEW.status=200 AND NEW.result_version=2 BEGIN SELECT RAISE(ABORT, 'synthetic receipt failure'); END").run()
    try {
      await observePublish(500)
      assert.deepEqual(await state(), draftState)
      assert.deepEqual(await request(board, 200, { role: 'viewer' }), [])
      assert.deepEqual(await outbox(), [])
    } finally {
      await db.prepare('DROP TRIGGER fixture_reject_receipt').run()
    }
    log('receipt-failure-rolls-back-publication', { visible: 0, outboundEvents: 0 })
    if (inert) {
      const trace = randomUUID()
      const lost = await request(publish, 502, { ...publishRequest, trace, loseReply: true })
      assert.equal(lost, '')
      // Only the private API completion was observed. The client got no receipt.
      assert.deepEqual(samples.splice(0).map(row => [row.id, row.component, row.status]), [[trace, 'api', 200]])
      const committed = await state()
      assert.deepEqual(committed.row, { draft: 0, version: 2 })
      assert.deepEqual(committed.audit.map(row => row.action), ['create', 'publish'])
      assert.equal(committed.audit[1].actor_email, 'operator@example.test')
      assert.equal(committed.receiptCount, draftState.receiptCount + 1)
      assert.deepEqual(committed.receipts, [{ status: 201, result_version: 1 }, { status: 200, result_version: 2 }])
      assert.equal(committed.outbox.length, 1)
      const [pending] = committed.outbox
      assert.equal(pending.application_id, 'local-disabled')
      assert.equal(pending.incident_id, draft.id)
      assert.equal(pending.revision, 2)
      assert.equal(pending.state, 'pending')
      assert.equal(pending.attempt_count, 0)
      const envelope = JSON.parse(pending.wire_body)
      assert.equal(envelope.event_id, pending.event_id)
      assert.equal(envelope.application_id, pending.application_id)
      assert.deepEqual(JSON.parse(envelope.payload), { schema_version: 1, incident_id: draft.id, revision: 2 })
      const hash = createHash('sha256').update(['POST', publish, raw].join('\n')).digest('hex')
      assert.equal(await db.prepare('SELECT request_hash FROM mutation_receipts WHERE request_key=? AND actor_id=?')
        .bind(publishKey, operator.id).first('request_hash'), hash)
      await runtime.dispose()
      runtime = start()
      db = await runtime.getD1Database('DB', 'operations')
      assert.deepEqual(await state(), committed)
      await competingReplays()
      const operations = await runtime.getWorker('operations')
      assert.equal((await operations.scheduled({ cron: '* * * * *' })).outcome, 'ok')
      assert.deepEqual(await state(), committed)
      assert.deepEqual((await observeBoard('viewer')).map(row => row.id), [draft.id])
      log('inert-publication-recovery', {
        lostReply: 502, privateCommit: 200, retries: 1, changedBytes: 409, wrongActor: 403,
        revisions: 1, publishAudits: 1, publishReceipts: 1, pending: 1, sendAttempts: 0,
        pendingAgeMs: Date.now() - pending.created_at,
      })
      return
    }
    // Two simultaneous retries use the same operation identity after the
    // failed receipt write. Both must observe the single committed result.
    armProjectionBarrier()
    const heldRead = request(board, 200, { role: 'viewer', holdProjection: true })
    await projectionReady
    let retries
    try {
      retries = await Promise.all([
        request(publish, 200, publishRequest),
        request(publish, 200, publishRequest),
      ])
    } finally {
      projectionRelease()
    }
    assert.deepEqual(await heldRead, [])
    assert.deepEqual(retries[0], retries[1])
    // This is an upper bound from both acknowledgements to the first
    // authorized read. It does not measure provider replication latency.
    const acknowledged = globalThis.performance.now()
    const immediate = await observeBoard('viewer')
    const elapsedMs = globalThis.performance.now() - acknowledged
    assert.deepEqual(immediate.map(row => row.id), [draft.id])
    log('held-stale-projection-then-fresh-read', { heldVisible: 0, freshVisible: 1, outboundEvents: 0 })
    log('ack-to-board-read', { elapsedMs, visible: 1 })
    const recovered = await state()
    assert.deepEqual(recovered.row, { draft: 0, version: 2 })
    assert.equal(recovered.audit.filter(entry => entry.action === 'publish').length, 1)
    assert.equal(recovered.receipts.filter(entry => entry.result_version === 2).length, 1)
    assert.deepEqual(recovered.outbox, [])
    log('concurrent-retry-after-receipt-failure', { attempts: 2, publications: 1, outboundEvents: 0 })
    // A competing replay with the same key but a different body must fail
    // even while the valid replay is being served.
    await competingReplays()
    assert.deepEqual(await state(), recovered)
    log('concurrent-replay-key-conflict', { publications: 1, outboundEvents: 0 })
  }
  const result = await observePublish(200)
  assert.deepEqual(result, { id: draft.id, version: 2 })
  assert.deepEqual(await observePublish(200), result)
  await request(publish, 409, { ...publishRequest, raw: '{ "version":1 }' })
  await request(publish + '?variant=1', 409, publishRequest)
  const expectedHash = createHash('sha256').update(['POST', publish, raw].join('\n')).digest('hex')
  const receipt = await db.prepare('SELECT request_hash FROM mutation_receipts WHERE request_key=?').bind(publishKey).first()
  assert.equal(receipt.request_hash, expectedHash)
  const committed = await state()
  assert.deepEqual(committed.row, { draft: 0, version: 2 })
  assert.deepEqual(committed.audit.map(entry => [entry.action, entry.actor_email]), [
    ['create', 'operator@example.test'], ['publish', 'operator@example.test'],
  ])
  assert.deepEqual(committed.receipts, [{ status: 201, result_version: 1 }, { status: 200, result_version: 2 }])
  assert.equal(committed.receiptCount, 2)
  // Read across the actual status binding with no publication credentials.
  // Separate denied, recovered and restarted reads from mutation samples.
  async function observeBoard(role) {
    assert.equal(samples.length, 0)
    const trace = randomUUID()
    const status = role === 'viewer' ? 200 : 401
    const result = await request(board, status, { role, trace })
    if (status === 401) {
      assert.ok(!JSON.stringify(result).includes(draft.id))
      assert.ok(!JSON.stringify(result).includes('Synthetic publication'))
    }
    const pair = samples.splice(0)
    assert.deepEqual(pair.map(row => row.component), ['api', 'gateway'])
    for (const row of pair) {
      assert.ok(Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0)
      assert.deepEqual(row, {
        id: trace, component: row.component, bundle: digests[row.component], status, elapsedMs: row.elapsedMs,
      })
      log('local-projection-span', row)
    }
    return result
  }
  // A wrong selector must never fall through to this board or its assets.
  // No preview dispatcher is bound. A well-formed selector fails closed.
  async function observeRoute(path, role, selector, status, components) {
    assert.equal(samples.length, 0)
    const trace = randomUUID()
    const value = await request(path, status, { role, selector, trace })
    const rows = samples.splice(0)
    assert.deepEqual(rows.map(row => row.component), components)
    assert.deepEqual(rows.map(row => row.status), components.map(component =>
      component === 'gateway' || role === 'otherAudience' ? status : 200))
    for (const row of rows) {
      assert.ok(Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0)
      assert.deepEqual(row, {
        id: trace, component: row.component, bundle: digests[row.component], status: row.status, elapsedMs: row.elapsedMs,
      })
      log('local-route-span', row)
    }
    assert.equal(rows.at(-1).status, status)
    if (status !== 200) {
      assert.ok(!JSON.stringify(value).includes(draft.id))
      assert.ok(!JSON.stringify(value).includes('Synthetic publication'))
    }
    return value
  }
  const absent = 'branch-' + '1'.repeat(24)
  for (const path of [board, statusModule, adminModule]) {
    await observeRoute(path, 'operator', 'bad-selector', 400, ['gateway'])
    await observeRoute(path, 'otherAudience', absent, 401, ['api', 'gateway'])
    await observeRoute(path, 'operator', absent, 503, ['api', 'gateway'])
  }
  await observeRoute(adminModule, 'viewer', undefined, 403, ['api', 'gateway'])
  const assetChain = ['api', 'assets', 'gateway']
  assert.equal(await observeRoute(statusModule, 'viewer', undefined, 200, assetChain),
    await readFile(join(assetDirectory('status'), statusModule), 'utf8'))
  assert.equal(await observeRoute(adminModule, 'operator', undefined, 200, assetChain),
    await readFile(join(assetDirectory('admin'), adminModule.slice('/admin'.length)), 'utf8'))
  assert.deepEqual(await state(), committed)
  const published = await observeBoard('viewer')
  // This bounds a local post-ack read only; it is not a replication-lag SLA.
  const readStarted = globalThis.performance.now()
  assert.deepEqual(await observeBoard('viewer'), published)
  log('local-post-commit-projection-read', { elapsedMs: globalThis.performance.now() - readStarted, visible: published.length })
  await observeBoard(undefined)
  await observeBoard('otherAudience')
  assert.deepEqual(await state(), committed)
  assert.deepEqual(await observeBoard('viewer'), published)
  assert.deepEqual(published.map(({ id, title }) => ({ id, title })), [{ id: draft.id, title: 'Synthetic publication' }])
  log('atomic-publication-and-exact-replay', { version: 2, auditRows: 2, receipts: 2 })

  await runtime.dispose()
  runtime = start()
  db = await runtime.getD1Database('DB', 'operations')
  await observeBoard('otherAudience')
  assert.deepEqual(await observeBoard('viewer'), published)
  assert.deepEqual(await observePublish(200), result)
  if (!transport) {
    await competingReplays()
    assert.deepEqual(await outbox(), [])
    log('concurrent-replay-after-restart', { publications: 1, outboundEvents: 0 })
  }
  await observePublish(403, { ...publishRequest, role: 'recovery' })
  await observePublish(409, { role: 'recovery', actor: recovery.id, key: key(), raw })
  assert.deepEqual(await request(board, 200, { role: 'recovery' }), published)
  const restarted = await runtime.getD1Database('DB', 'operations')
  const counted = await restarted.prepare('SELECT count(*) AS count FROM mutation_receipts').first()
  assert.equal(counted.count, 2)
  assert.deepEqual(await outbox(restarted), committed.outbox)
  const afterRestart = await restarted.prepare(
    'SELECT action, actor_email FROM audit_events WHERE entity_id=? ORDER BY rowid'
  ).bind(draft.id).all()
  assert.deepEqual(afterRestart.results, committed.audit)
  if (!transport) {
    assert.deepEqual(await outbox(restarted), [])
    // Holding the original identity and exact receipt must not preserve
    // publication access after the bootstrap administrator withdraws it.
    await request('/api/v1/admin/users/' + operator.id, 200, {
      role: 'bootstrap', method: 'PATCH', raw: JSON.stringify({ role: 'viewer', version: operator.version }),
    })
    assert.equal((await request('/api/v1/auth/me', 200, { role: 'operator' })).role, 'viewer')
    await observePublish(403)
    assert.deepEqual(await state(), committed)
    assert.deepEqual(await request(board, 200, { role: 'operator' }), published)
    log('publisher-demoted-after-restart', { replay: 403, publications: 1, outboundEvents: 0 })
    // Permission loss must survive another cold start. Neither a changed
    // request nor a fresh key should reveal an old receipt to a viewer.
    await runtime.dispose()
    runtime = start()
    db = await runtime.getD1Database('DB', 'operations')
    const demoted = await request('/api/v1/auth/me', 200, { role: 'operator' })
    assert.equal(demoted.role, 'viewer')
    await observeBatch([
      [403, publishRequest],
      [403, { ...publishRequest, raw: '{ "version":1 }' }],
      [403, { ...publishRequest, key: key() }],
    ])
    assert.deepEqual(await state(), committed)
    await request('/api/v1/admin/users/' + operator.id, 200, {
      role: 'bootstrap', method: 'PATCH', raw: JSON.stringify({ role: 'operator', version: demoted.version }),
    })
    await competingReplays()
    assert.deepEqual(await state(), committed)
    assert.deepEqual(await request(board, 200, { role: 'viewer' }), published)
    log('publisher-recovery-after-restart', { denied: 3, publications: 1, outboundEvents: 0 })
    // Retire the synthetic rollback grant and reject a stale regrant.
    // The publisher must still be able to replay its original receipt.
    const recoveryPath = '/api/v1/admin/users/' + recovery.id
    const retire = { role: 'bootstrap', method: 'PATCH', raw: JSON.stringify({ role: 'viewer', version: recovery.version }) }
    const recoveryAudit = async () => (await db.prepare(
      "SELECT action, actor_email, details FROM audit_events WHERE entity_type='user' AND entity_id=? ORDER BY rowid"
    ).bind(recovery.id).all()).results.map(entry => [entry.action, entry.actor_email, JSON.parse(entry.details)])
    const grantEvent = ['update', 'bootstrap@example.test', { role: 'operator' }]
    assert.deepEqual(await recoveryAudit(), [grantEvent])
    // A failed audit insert must leave the role and version intact, so the
    // bootstrap administrator can safely retry the original retirement.
    await db.prepare("CREATE TRIGGER fixture_reject_retirement BEFORE INSERT ON audit_events WHEN NEW.entity_type='user' BEGIN SELECT RAISE(ABORT, 'synthetic retirement audit failure'); END").run()
    try {
      await request(recoveryPath, 500, retire)
      const unchanged = await request('/api/v1/auth/me', 200, { role: 'recovery' })
      assert.equal(unchanged.role, 'operator')
      assert.equal(unchanged.version, recovery.version)
      assert.deepEqual(await recoveryAudit(), [grantEvent])
      assert.deepEqual(await state(), committed)
    } finally {
      await db.prepare('DROP TRIGGER fixture_reject_retirement').run()
    }
    // Lose the bootstrap process before retry. A failed retirement must
    // survive a restart without granting the operator self-administration.
    await runtime.dispose()
    runtime = start()
    db = await runtime.getD1Database('DB', 'operations')
    const beforeRetry = await request('/api/v1/auth/me', 200, { role: 'recovery' })
    assert.equal(beforeRetry.role, 'operator')
    assert.equal(beforeRetry.version, recovery.version)
    await request(recoveryPath, 403, { ...retire, role: 'recovery' })
    assert.deepEqual(await recoveryAudit(), [grantEvent])
    assert.deepEqual(await state(), committed)
    // Two bootstrap requests retry the same version after the failed audit.
    // Exactly one version increment and one retirement audit must survive.
    const retries = await Promise.all([
      request(recoveryPath, [200, 409], retire),
      request(recoveryPath, [200, 409], retire),
    ])
    assert.deepEqual(retries.sort((a, b) => a - b), [200, 409])
    await request(recoveryPath, 409, retire)
    await request(recoveryPath, 409, {
      role: 'bootstrap', method: 'PATCH', raw: JSON.stringify({ role: 'operator', version: recovery.version }),
    })
    await runtime.dispose()
    runtime = start()
    db = await runtime.getD1Database('DB', 'operations')
    const retired = await request('/api/v1/auth/me', 200, { role: 'recovery' })
    assert.equal(retired.role, 'viewer')
    assert.equal(retired.version, recovery.version + 1)
    assert.deepEqual(await recoveryAudit(), [grantEvent, ['update', 'bootstrap@example.test', { role: 'viewer' }]])
    // Replay both stale intents after the process that committed retirement
    // is gone. The persisted version must fence both directions of the change.
    await Promise.all([
      request(recoveryPath, 409, retire),
      request(recoveryPath, 409, {
        role: 'bootstrap', method: 'PATCH', raw: JSON.stringify({ role: 'operator', version: recovery.version }),
      }),
    ])
    const afterStaleRace = await request('/api/v1/auth/me', 200, { role: 'recovery' })
    assert.equal(afterStaleRace.role, 'viewer')
    assert.equal(afterStaleRace.version, retired.version)
    assert.deepEqual(await recoveryAudit(), [grantEvent, ['update', 'bootstrap@example.test', { role: 'viewer' }]])
    assert.deepEqual(await state(), committed)
    // A current version must not let either operator restore rollback access.
    // Check both denials before accepting the original publication receipt.
    const currentRegrant = { method: 'PATCH', raw: JSON.stringify({ role: 'operator', version: retired.version }) }
    await Promise.all([
      request(recoveryPath, 403, { ...currentRegrant, role: 'operator' }),
      request(recoveryPath, 403, { ...currentRegrant, role: 'recovery' }),
    ])
    const assertStillRetired = async () => {
      const viewer = await request('/api/v1/auth/me', 200, { role: 'recovery' })
      assert.equal(viewer.role, 'viewer')
      assert.equal(viewer.version, retired.version)
      assert.deepEqual(await recoveryAudit(), [grantEvent, ['update', 'bootstrap@example.test', { role: 'viewer' }]])
      assert.deepEqual(await state(), committed)
    }
    await assertStillRetired()
    log('recovery-current-version-regrant-denied', { publisher: 403, retired: 403, outboundEvents: 0 })
    // Even an authorized regrant must remain atomic with its audit. Lose
    // the runtime after the failed transaction and read the role back cold.
    await db.prepare("CREATE TRIGGER fixture_reject_regrant BEFORE INSERT ON audit_events WHEN NEW.entity_type='user' BEGIN SELECT RAISE(ABORT, 'synthetic regrant audit failure'); END").run()
    try {
      await request(recoveryPath, 500, { ...currentRegrant, role: 'bootstrap' })
      // A cold read alone could hide stale authorization in the live process.
      // Exercise both receipt lookup and a fresh mutation before restarting.
      await assertStillRetired()
      await observeBatch([
        [403, { ...publishRequest, role: 'recovery' }],
        [403, { role: 'recovery', actor: recovery.id, key: key(), raw }],
      ])
      await assertStillRetired()
      log('recovery-regrant-denied-before-restart', { denied: 2, publications: 1, outboundEvents: 0 })
    } finally {
      await db.prepare('DROP TRIGGER fixture_reject_regrant').run()
    }
    await runtime.dispose()
    runtime = start()
    db = await runtime.getD1Database('DB', 'operations')
    await assertStillRetired()
    log('recovery-regrant-audit-rollback', { failed: 500, role: 'viewer', outboundEvents: 0 })
    // Retry the failed recovery grant using the same version. One
    // retry wins and the other sees a conflict. Retire the new version again
    // before checking the original receipt from a cold process.
    const regrant = { ...currentRegrant, role: 'bootstrap' }
    const retried = await Promise.all([request(recoveryPath, [200, 409], regrant), request(recoveryPath, [200, 409], regrant)])
    assert.deepEqual(retried.sort((a, b) => a - b), [200, 409])
    const restored = await request('/api/v1/auth/me', 200, { role: 'recovery' })
    assert.equal(restored.version, retired.version + 1)
    assert.equal(restored.role, 'operator')
    await request(recoveryPath, 409, retire)
    await request(recoveryPath, 200, { ...retire, raw: JSON.stringify({ role: 'viewer', version: restored.version }) })
    // Reuse exactly the same failed intent on both sides of the cold restart.
    // A stale cache must not admit it or insert an idempotency receipt.
    const retiredIntent = { role: 'recovery', actor: recovery.id, key: key(), raw }
    const [liveReplay] = await observeBatch([
      [200, publishRequest],
      [403, { ...publishRequest, role: 'recovery' }],
      [403, retiredIntent],
    ])
    assert.deepEqual(liveReplay, result)
    assert.deepEqual(await state(), committed)
    await runtime.dispose()
    runtime = start()
    db = await runtime.getD1Database('DB', 'operations')
    await request(recoveryPath, 409, regrant)
    const closed = await request('/api/v1/auth/me', 200, { role: 'recovery' })
    assert.equal(closed.role, 'viewer')
    assert.equal(closed.version, restored.version + 1)
    const retiredEvent = ['update', 'bootstrap@example.test', { role: 'viewer' }]
    assert.deepEqual(await recoveryAudit(), [grantEvent, retiredEvent, grantEvent, retiredEvent])
    assert.deepEqual(await state(), committed)
    log('recovery-regrant-retired-again', { retried, stale: 409, role: 'viewer', outboundEvents: 0 })
    log('recovery-stale-intents-after-restart', { retire: 409, regrant: 409, outboundEvents: 0 })
    log('recovery-retirement-audit-rollback', {
      failed: 500, selfRetirement: 403, concurrentRetries: retries, staleRetry: 409, committedRetirements: 1, outboundEvents: 0,
    })
    const [original] = await observeBatch([
      [200, publishRequest],
      [403, { ...publishRequest, role: 'recovery' }],
      [403, retiredIntent],
    ])
    assert.deepEqual(original, result)
    assert.deepEqual(await request(board, 200, { role: 'recovery' }), published)
    assert.deepEqual(await state(), committed)
    log('recovery-grant-retired-after-restart', { staleRegrant: 409, denied: 2, publications: 1, outboundEvents: 0 })
    assert.equal(traceIds.size, 31)
    log('isolated-recovery-operator', { borrowedReceipt: 403, staleWrite: 409, outboundEvents: 0, pairedTraces: traceIds.size })
  }
  log('restart-read-and-replay')

  if (transport) {
    const [row] = committed.outbox
    assert.equal(committed.outbox.length, 1)
    assert.equal(row.revision, 2)
    assert.equal(row.envelope_version, 1)
    assert.equal(row.state, 'pending')
    assert.deepEqual(JSON.parse(JSON.parse(row.wire_body).payload), { schema_version: 1, incident_id: draft.id, revision: 2 })
    assert.equal(transport.admissions.length, 0)

    // Leave every binding present under the hosted environment label to check the delivery fence.
    await runtime.dispose()
    runtime = start('staging')
    const tick = async () => {
      const operations = await runtime.getWorker('operations')
      assert.equal((await operations.scheduled({ cron: '* * * * *' })).outcome, 'ok')
    }
    await tick()
    const hosted = await runtime.getD1Database('DB', 'operations')
    const hostedDraft = await request(admin, 201, { ...mutation, raw: draftBody, key: key() })
    await request(admin + '/' + hostedDraft.id + '/publish', 200, { ...mutation, raw, key: key() })
    assert.deepEqual(await outbox(hosted), committed.outbox)
    assert.equal(transport.admissions.length, 0)
    log('staging-relay-fenced')

    await runtime.dispose()
    runtime = start()
    const local = await runtime.getD1Database('DB', 'operations')
    await tick()
    const [lostAck] = await outbox(local)
    assert.equal(lostAck.state, 'pending')
    assert.equal(lostAck.last_outcome, 'unconfirmed')
    assert.equal(lostAck.attempt_count, 1)
    await tick()
    assert.equal(transport.admissions.length, 1)
    await local.prepare('UPDATE incident_publication_outbox SET next_attempt_at=0 WHERE event_id=?').bind(row.event_id).run()
    await tick()
    const [forwarded] = await outbox(local)
    assert.equal(forwarded.event_id, row.event_id)
    assert.equal(forwarded.state, 'admitted')
    assert.equal(forwarded.last_outcome, 'already_ingested')
    assert.equal(forwarded.attempt_count, 2)
    assert.equal(forwarded.wire_body, row.wire_body)
    log('loss-of-admission-ack-reconciled', { eventId: row.event_id, revision: row.revision, attempts: 2 })

    await transport.prove({ eventId: row.event_id, wireBody: row.wire_body, log, async readBoard() {
      const visible = await request(board, 200, { role: 'viewer' })
      assert.deepEqual(visible.find(({ id }) => id === draft.id), published[0])
    } })

    const asAdmin = { role: 'bootstrap' }
    const vaults = '/api/v1/bsp/admin/vaults'
    const channels = '/api/v1/bsp/admin/notifications/channels'
    const post = (path, status, body, actor = asAdmin) => request(path, status, { ...actor, raw: JSON.stringify(body) })
    const vault = await post(vaults, 201, { name: 'Local alert fixture' })
    const secret = await post(vaults + '/' + vault.id + '/secrets', 201, {
      name: 'Local alert token', type: 'value', value: transport.alertToken,
    })
    const channel = await post(channels, 201, { name: 'Local alert', endpointId: 'local-alert',
      vaultId: vault.id, secretId: secret.id, enabled: false, checkIds: [], expectedChecks: [] })
    const testAlert = channels + '/' + channel.id + '/test'
    await post(testAlert, 403, { version: 1 }, mutation)
    await post(testAlert, 200, { version: 1 })
    await transport.verifyAlert()
    const history = await local.prepare('SELECT result FROM notification_test_deliveries WHERE channel_id=?').bind(channel.id).all()
    assert.deepEqual(history.results, [{ result: 'sent' }])
    log('independent-test-alert-acknowledged', { receiverReceipts: 1, deliveryHistory: 'sent' })

    const bspIncidents = '/api/v1/bsp/admin/incidents'
    const visibleCreate = { ...mutation, raw: JSON.stringify({
      title: 'Synthetic visible create', body: 'BSP compatibility', impact: 'minor', draft: false,
    }), key: key() }
    const visible = await request(bspIncidents, 201, visibleCreate)
    assert.equal(typeof visible.id, 'number')
    assert.deepEqual(await request(bspIncidents, 201, visibleCreate), visible)
    const visibleEvents = (await outbox(local)).filter(event => event.event_id !== row.event_id)
    assert.equal(visibleEvents.length, 1)
    assert.equal(visibleEvents[0].revision, 1)
    await tick()
    await transport.deliverVisibleCreate(visibleEvents[0].event_id)
    log('bsp-visible-create-replay', { revision: 1, effects: 1 })

    await transport.revoke(row.wire_body)
    await tick()
    assert.equal(transport.admissions.length, 3)
    assert((await outbox(local)).every(event => event.state === 'admitted'))
    log('drained-producer-revoked')
  } else {
    // Private route-controller rehearsal only. The normal publication path
    // above has finished. No transport binding, timer or subscriber is active.
    assert.equal(Boolean(transport), false)
    const current = async role => request('/api/v1/auth/me', 200, { role })
    for (const role of ['operator','recovery']) {
      const user = await current(role)
      if (user.role !== 'operator') await request('/api/v1/admin/users/' + user.id, 200, {
        role:'bootstrap', method:'PATCH', raw:JSON.stringify({role:'operator', version:user.version}),
      })
    }
    await db.batch([
      db.prepare('CREATE TABLE fixture_route (epoch INTEGER PRIMARY KEY, read_only INTEGER NOT NULL, rollback_actor TEXT NOT NULL)'),
      db.prepare('CREATE TABLE fixture_reversal (epoch INTEGER PRIMARY KEY, actor TEXT NOT NULL)'),
      db.prepare('CREATE TABLE fixture_projection (incident TEXT PRIMARY KEY, revision INTEGER NOT NULL)'),
      db.prepare('INSERT INTO fixture_route VALUES (1,0,?)').bind(recovery.id),
    ])
    const route = () => db.prepare('SELECT epoch,read_only FROM fixture_route').first()
    const reverse = async (role, expected) => {
      const principal = await current(role)
      const change = await db.prepare(`UPDATE fixture_route SET read_only=1,epoch=epoch+1
        WHERE read_only=0 AND epoch=? AND rollback_actor=? AND EXISTS
        (SELECT 1 FROM users WHERE id=rollback_actor AND role='operator') RETURNING epoch`).bind(expected, principal.id).all()
      // D1 meta.changes includes the audit trigger. Count only returned route rows.
      return change.results.length
    }
    await db.prepare(`CREATE TRIGGER fixture_audit AFTER UPDATE ON fixture_route
      BEGIN INSERT INTO fixture_reversal VALUES(NEW.epoch,NEW.rollback_actor); END`).run()
    assert.equal(await reverse('operator',1),0)
    assert.equal(await reverse('viewer',1),0)
    assert.equal(await reverse('recovery',0),0)
    await db.prepare("CREATE TRIGGER fixture_fault BEFORE INSERT ON fixture_reversal BEGIN SELECT RAISE(ABORT,'reversal audit failure'); END").run()
    await assert.rejects(reverse('recovery',1), /reversal audit failure/)
    await db.prepare('DROP TRIGGER fixture_fault').run()
    assert.deepEqual(await route(), {epoch:1,read_only:0})
    assert.equal(await db.prepare('SELECT count(*) FROM fixture_reversal').first('count(*)'),0)
    assert.deepEqual(await request(publish,200,publishRequest), result)
    await request(publish,409,{role:'recovery',actor:recovery.id,key:key(),raw})
    // Seed an inert outbox record for the actual committed projection. Keep
    // advancement behind an explicit barrier instead of sleeping for visibility.
    const event = randomUUID()
    await db.prepare(`INSERT INTO incident_publication_outbox
      (event_id,incident_id,revision,envelope_version,application_id,wire_body,created_at,next_attempt_at)
      SELECT ?,id,version,1,'local-disabled','{}',0,0 FROM incidents WHERE id=? AND draft=0`).bind(event,draft.id).run()
    const visible = () => db.prepare('SELECT revision FROM fixture_projection').first()
    assert.equal(await visible(),null)
    assert.equal((await outbox()).length,1)
    const project = async () => (await db.prepare(`INSERT OR IGNORE INTO fixture_projection
      SELECT incident_id,revision FROM incident_publication_outbox WHERE event_id=?`).bind(event).run()).meta.changes
    assert.equal(await project(),1)
    assert.equal(await project(),0)
    assert.deepEqual(await visible(),{revision:2})
    assert.equal(await reverse('recovery',1),1)
    assert.equal(await reverse('recovery',1),0)
    assert.equal(await reverse('recovery',2),0)
    const verifyReversal = async () => {
      assert.deepEqual(await route(),{epoch:2,read_only:1})
      assert.deepEqual((await db.prepare('SELECT * FROM fixture_reversal').all()).results,[{epoch:2,actor:recovery.id}])
      const [pending] = await outbox()
      assert.equal(pending.attempt_count,0)
      assert.equal(pending.state,'pending')
      assert.deepEqual(await visible(),{revision:2})
      assert.deepEqual(await request(board,200,{role:'viewer'}),published)
      for (const [role,actor] of [['operator',operator.id],['recovery',recovery.id]]) {
        await request(publish,405,{role,actor,raw,key:key()})
        await request(admin,405,{role,actor,raw:draftBody,key:key()})
      }
      assert.deepEqual({...await state(),outbox:[]},committed)
    }
    for (let boot=0; boot<2; boot++) {
      const control = await route()
      await runtime.dispose()
      runtime = start('local',control.read_only===1)
      db = await runtime.getD1Database('DB','operations')
      await verifyReversal()
    }
    log('fixture-route-reversal', {actors:2, reversalAudits:1, projectionCommits:1, restarts:2, pending:1, outboundEvents:0})
    assert.deepEqual(committed.outbox, [])
  }
}

try {
  await exercise()
} finally {
  try { await Promise.all([runtime?.dispose(), transport?.close()]) }
  finally {
    await rm(fixture, { recursive: true, force: true })
    await assert.rejects(access(fixture), { code: 'ENOENT' })
    log('local-fixture-removed')
  }
}
