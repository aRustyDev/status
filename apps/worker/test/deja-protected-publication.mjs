import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { log as print } from 'node:console'
import { createHash, randomUUID } from 'node:crypto'
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import { build } from 'esbuild'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const manifest = JSON.parse(await readFile(join(root, '.github/previews.yml'), 'utf8'))
const date = manifest.compatibilityDate
const origin = 'https://deja.example.test'
const issuer = 'https://deja-bootstrap.cloudflareaccess.com'
const audience = 'deja-local-bootstrap'
const board = '/api/v1/public/incidents'
const admin = '/api/v1/admin/incidents'
const names = ['bootstrap', 'operator', 'viewer']
const keys = await generateKeyPair('RS256', { extractable: true })
const jwk = { ...await exportJWK(keys.publicKey), kid: 'local', use: 'sig', alg: 'RS256' }
const tokens = Object.fromEntries(await Promise.all(names.map(async role => [
  role,
  await new SignJWT({ email: role + '@example.test' })
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer)
    .setAudience(audience).setSubject(role).setIssuedAt()
    .setExpirationTime('5m').sign(keys.privateKey),
])))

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

function start() {
  const apiWorker = scope => ({
    ...common, name: scope, script: api,
    d1Databases: { DB: databaseId },
    bindings: {
      API_SCOPE: scope, ACCESS_TEAM_DOMAIN: new URL(issuer).hostname,
      ACCESS_AUD: audience, GATUS_REQUIRED: 'false', ENDPOINTS: '[]',
    },
    outboundService: keySource,
  })
  const uiWorker = name => ({
    ...common, name: name + '-ui', script: assets, outboundService: blockedEgress,
    assets: { directory: assetDirectory(name), binding: 'ASSETS', run_worker_first: true, routerConfig: { has_user_worker: true } },
  })
  return new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: 0, resourcePersistencePath: join(fixture, 'v3'),
    workers: [{
      ...common, name: 'gateway', script: gateway, outboundService: blockedEgress,
      bindings: { UI_MODE: 'bsp' },
      serviceBindings: {
        API: 'operations', STATUS_API: 'status', MONITORING_API: 'monitoring',
        ADMIN_UI: 'admin-ui', STATUS_UI: 'status-ui',
      },
    }, ...['operations', 'status', 'monitoring'].map(apiWorker), ...['admin', 'status'].map(uiWorker)],
  }))
}

let runtime
async function request(path, expected, { role, raw, key, actor, requestOrigin = origin, accept, method } = {}) {
  const headers = new globalThis.Headers()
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
  assert.equal(response.status, expected, path + ' ' + body.slice(0, 300))
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  return response.headers.get('Content-Type')?.includes('application/json') ? JSON.parse(body) : body
}
const log = (check, details = {}) => print(JSON.stringify({ check, ...details }))
const key = () => Date.now() + '.' + randomUUID()

try {
  for (const name of ['admin', 'status']) await access(join(assetDirectory(name), 'index.html'))
  await writeFile(config, JSON.stringify({
    name: 'deja-local-bootstrap', compatibility_date: date, send_metrics: false,
    d1_databases: [{ binding: 'DB', database_name: 'deja-local-bootstrap', database_id: databaseId, migrations_dir: migrations }],
  }), { mode: 0o600 })
  execFileSync('npm', ['exec', '-w', '@status/worker', '--offline', '--', 'wrangler',
    'd1', 'migrations', 'apply', 'DB', '--local', '--force', '--config', config, '--persist-to', fixture], {
    cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  })

  runtime = start()
  const db = await runtime.getD1Database('DB', 'operations')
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
  await request('/', 401, { accept: 'text/html' })
  const boardHtml = await request('/', 200, { role: 'viewer', accept: 'text/html' })
  assert.equal(boardHtml, await readFile(join(assetDirectory('status'), 'index.html'), 'utf8'))
  await request('/admin/', 403, { role: 'viewer', accept: 'text/html' })
  await request('/admin', 308, { role: 'operator', accept: 'text/html' })
  const adminHtml = await request('/admin/', 200, { role: 'operator', accept: 'text/html' })
  assert.equal(adminHtml, await readFile(join(assetDirectory('admin'), 'index.html'), 'utf8'))
  const adminModule = /<script[^>]+src="([^"]+)"/.exec(adminHtml)?.[1]
  assert.match(adminModule, /^\/admin\/assets\//)
  await request(adminModule, 401)
  await request(adminModule, 403, { role: 'viewer' })
  await request(adminModule, 200, { role: 'operator' })
  await request('/admin/assets/missing.js', 404, { role: 'operator' })
  await request('/api/no-such-route', 404, { role: 'operator' })
  await request(board, 401)
  assert.deepEqual(await request(board, 200, { role: 'viewer' }), [])

  const mutation = { role: 'operator', actor: operator.id }
  const draftBody = JSON.stringify({ title: 'Synthetic publication', body: 'Isolated bootstrap witness', impact: 'minor', componentIds: [] })
  const draft = await request(admin, 201, { ...mutation, raw: draftBody, key: key() })
  assert.equal(draft.draft, true)
  const publish = admin + '/' + draft.id + '/publish'
  const state = async () => ({
    row: await db.prepare('SELECT draft,version FROM incidents WHERE id=?').bind(draft.id).first(),
    audit: (await db.prepare("SELECT action,actor_email FROM audit_events WHERE entity_id=? ORDER BY rowid").bind(draft.id).all()).results,
    receipts: (await db.prepare('SELECT status,result_version FROM mutation_receipts WHERE result_id=? ORDER BY result_version').bind(draft.id).all()).results,
    receiptCount: (await db.prepare('SELECT count(*) AS count FROM mutation_receipts').first()).count,
  })
  const draftState = await state()
  assert.deepEqual(draftState.row, { draft: 1, version: 1 })
  assert.deepEqual(await request(board, 200, { role: 'viewer' }), [])
  const raw = '{"version":1}'
  await request(publish, 403, { role: 'viewer', raw })
  await request(publish, 403, { ...mutation, raw, key: key(), requestOrigin: 'https://other.example.test' })
  await request(publish, 409, { ...mutation, raw: '{"version":2}', key: key() })
  assert.deepEqual(await state(), draftState)
  log('access-origin-draft-and-stale')

  const publishKey = key()
  const publishRequest = { ...mutation, raw, key: publishKey }
  await db.prepare("CREATE TRIGGER fixture_reject_publish BEFORE INSERT ON audit_events WHEN NEW.action='publish' BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END").run()
  await request(publish, 500, publishRequest)
  assert.deepEqual(await state(), draftState)
  assert.deepEqual(await request(board, 200, { role: 'viewer' }), [])
  await db.prepare('DROP TRIGGER fixture_reject_publish').run()
  const result = await request(publish, 200, publishRequest)
  assert.deepEqual(result, { id: draft.id, version: 2 })
  assert.deepEqual(await request(publish, 200, publishRequest), result)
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
  const published = await request(board, 200, { role: 'viewer' })
  assert.deepEqual(published.map(({ id, title }) => ({ id, title })), [{ id: draft.id, title: 'Synthetic publication' }])
  log('atomic-publication-and-exact-replay', { version: 2, auditRows: 2, receipts: 2 })

  await runtime.dispose()
  runtime = start()
  assert.deepEqual(await request(board, 200, { role: 'viewer' }), published)
  assert.deepEqual(await request(publish, 200, publishRequest), result)
  const restarted = await runtime.getD1Database('DB', 'operations')
  const counted = await restarted.prepare('SELECT count(*) AS count FROM mutation_receipts').first()
  assert.equal(counted.count, 2)
  log('restart-read-and-replay')
} finally {
  try { await runtime?.dispose() }
  finally {
    await rm(fixture, { recursive: true, force: true })
    await assert.rejects(access(fixture), { code: 'ENOENT' })
    log('local-fixture-removed')
  }
}
