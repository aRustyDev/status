import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { backupService, beginExport, finishExport, type BackupEnv } from '../src/core.ts'

class Digest extends WritableStream<Uint8Array> {
  readonly digest: Promise<ArrayBuffer>
  constructor() {
    const hash = createHash('sha256')
    let resolve!: (value: ArrayBuffer) => void
    const result = new Promise<ArrayBuffer>(r => { resolve = r })
    super({ write(chunk) { hash.update(chunk) }, close() { const result = hash.digest(); resolve(result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength) as ArrayBuffer) } })
    this.digest = result
  }
}
Object.defineProperty(crypto, 'DigestStream', { value: Digest, configurable: true })
const originalFetch = globalThis.fetch
after(() => { globalThis.fetch = originalFetch; Reflect.deleteProperty(crypto, 'DigestStream') })
class Bucket {
  objects = new Map<string, Uint8Array>()
  async put(key: string, body: string | ReadableStream) {
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(await new Response(body).arrayBuffer())
    this.objects.set(key, bytes)
    return { key, size: bytes.length }
  }
  async get(key: string) {
    const bytes = this.objects.get(key)
    if (!bytes) return null
    return { size: bytes.length, body: new Response(bytes).body!, json: async () => JSON.parse(new TextDecoder().decode(bytes)) }
  }
  async head(key: string) { const bytes = this.objects.get(key); return bytes ? { size: bytes.length } : null }
  async list(options: { limit: number; cursor?: string }) {
    const keys = [...this.objects.keys()].filter(key => key.startsWith('jobs/')).sort()
    const offset = Number(options.cursor ?? 0), end = offset + options.limit
    return { objects: keys.slice(offset, end).map(key => ({ key, uploaded: new Date(1000) })), truncated: keys.length > end, cursor: String(end) }
  }
}
class Workflows {
  ids = new Set<string>()
  async create(options: {id:string}) { if (this.ids.has(options.id)) throw new Error('exists'); this.ids.add(options.id) }
  async get(id:string) { if (!this.ids.has(id)) throw new Error('missing'); return { status: async () => ({ status: 'running' }) } }
}
const id = 'a'.repeat(64)
function fixture() {
  const bucket = new Bucket(), workflows = new Workflows()
  const env = { BACKUP_BUCKET: bucket, BACKUP_WORKFLOW: workflows, ACCOUNT_ID: 'account', DATABASE_ID: 'db', D1_EXPORT_TOKEN: 'private-token' } as unknown as BackupEnv
  return { bucket, workflows, env }
}
const createdAt = String(Date.now())
function request(path: string, method = 'GET', backupId = id) { return new Request(`https://backup.internal${path}`, { method, headers: { 'x-backup-id': backupId, 'x-backup-created-at': createdAt } }) }

test('health probes only one R2 read and reports failure without details', async () => {
  const { env, bucket } = fixture()
  const calls: string[] = []
  bucket.head = async key => { calls.push(key); return null }
  bucket.list = async () => { throw new Error('health must not list jobs') }
  const healthy = await backupService(request('/health'), env)
  assert.equal(healthy.status, 200)
  assert.equal(healthy.headers.get('cache-control'), 'no-store')
  assert.deepEqual(calls, ['health-probe'])
  bucket.head = async () => { throw new Error('private R2 detail') }
  const failed = await backupService(request('/health'), env)
  assert.equal(failed.status, 503)
  assert.doesNotMatch(await failed.text(), /private R2 detail/)
  assert.equal((await backupService(request('/health', 'POST'), env)).status, 404)
})

test('starts one idempotent job and lists its running state', async () => {
  const { env, workflows } = fixture()
  assert.equal((await backupService(request('/backups', 'POST', 'invalid'), env)).status, 400)
  assert.equal((await backupService(request('/backups', 'POST'), env)).status, 202)
  assert.equal((await backupService(request('/backups', 'POST'), env)).status, 202)
  assert.equal(workflows.ids.size, 1)
  const page = await (await backupService(request('/backups'), env)).json() as {backups:Array<{id:string;state:string}>}
  assert.deepEqual(page.backups.map(item => [item.id,item.state]), [[id,'running']])
})

test('paginates jobs in request order when more than one page exists', async () => {
  const { env, bucket, workflows } = fixture()
  for (let i = 0; i < 101; i++) {
    const jobId = i.toString(16).padStart(64, '0')
    workflows.ids.add(jobId)
    const reverse = String(9_999_999_999_999 - (Number(createdAt) - i * 1000)).padStart(13, '0')
    await bucket.put(`jobs/${reverse}-${jobId}.json`, '{}')
  }
  const page = await (await backupService(request('/backups'), env)).json() as {backups:Array<{id:string}>;nextCursor:string}
  assert.equal(page.nextCursor, '20')
  assert.equal(page.backups.length, 20)
  assert.ok(page.backups.some(item => item.id === '0'.repeat(64)))
  const next = await (await backupService(request(`/backups?cursor=${page.nextCursor}`), env)).json() as {backups:Array<{id:string}>}
  assert.ok(next.backups.some(item => item.id === (20).toString(16).padStart(64, '0')))
  assert.ok(!next.backups.some(item => item.id === '0'.repeat(64)))
})

test('exports, stores, verifies, and detects corruption without leaking credentials', async () => {
  const { env, bucket } = fixture()
  let polls = 0
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith('https://api.cloudflare.com/')) {
      assert.equal((init?.headers as Record<string,string>).Authorization, 'Bearer private-token')
      const body = JSON.parse(String(init?.body)) as {output_format?:string;current_bookmark?:string}
      if (!body.current_bookmark) return Response.json({ success: true, result: { at_bookmark: 'checkpoint' } })
      assert.equal(body.current_bookmark, 'checkpoint')
      if (polls++ === 0) return Response.json({ success: true, result: {} })
      return Response.json({ success: true, result: { status: 'complete', result: { signed_url: 'https://download.example/backup.sql?secret=never-log' } } })
    }
    assert.equal(init?.redirect, 'manual')
    assert.equal(init?.headers, undefined)
    return new Response('CREATE TABLE example (id INTEGER); INSERT INTO example VALUES (1);')
  }
  const checkpoint = await beginExport(env)
  await backupService(request('/backups', 'POST'), env)
  await assert.rejects(finishExport(env,id,checkpoint), /not ready/)
  await finishExport(env,id,checkpoint)
  assert.equal((await backupService(request(`/backups/${id}/verify`),env)).status, 200)
  const page = await (await backupService(request('/backups'),env)).json() as {backups:Array<{state:string}>}
  assert.equal(page.backups[0]?.state, 'complete')
  const download = await backupService(request(`/backups/${id}/download`),env)
  assert.equal(download.status, 200)
  const sql = await download.text()
  const isolated = new DatabaseSync(':memory:')
  try { isolated.exec(sql); assert.equal(isolated.prepare('SELECT id FROM example').get()?.['id'], 1) }
  finally { isolated.close() }
  assert.doesNotMatch(JSON.stringify([...bucket.objects.keys()]), /private-token|never-log/)
  bucket.objects.set(`exports/${id}.sql`, new TextEncoder().encode('x'.repeat((await bucket.get(`exports/${id}.sql`))!.size)))
  assert.equal((await backupService(request(`/backups/${id}/verify`),env)).status, 409)
  bucket.objects.delete(`exports/${id}.sql`)
  const missing = await (await backupService(request('/backups'),env)).json() as {backups:Array<{state:string}>}
  assert.equal(missing.backups[0]?.state, 'failed')
})

test('fails closed on an unavailable export and malformed backup identifiers', async () => {
  const { env } = fixture()
  globalThis.fetch = async () => Response.json({ success: false, errors: [{ message: 'private-token' }] }, { status: 403 })
  await assert.rejects(beginExport(env), error => error instanceof Error && !error.message.includes('private-token'))
  assert.equal((await backupService(request('/backups/../../download'),env)).status, 404)
  globalThis.fetch = async () => { throw new Error('private-token in network exception') }
  await assert.rejects(beginExport(env), error => error instanceof Error && error.message === 'D1 export could not be started')
  globalThis.fetch = async () => new Response('private-token in malformed JSON')
  await assert.rejects(finishExport(env,id,'checkpoint'), error => error instanceof Error && error.message === 'D1 export is unavailable')
})

test('rejects missing or malformed manifests and never serves an incomplete export', async () => {
  const { env, bucket } = fixture()
  await bucket.put(`exports/${id}.sql`, 'SELECT 1;')
  assert.equal((await backupService(request(`/backups/${id}/verify`), env)).status, 404)
  assert.equal((await backupService(request(`/backups/${id}/download`), env)).status, 404)

  await bucket.put(`exports/${id}.json`, JSON.stringify({ id, createdAt: Date.now(), size: 9, sha256: 'invalid' }))
  assert.equal((await backupService(request(`/backups/${id}/verify`), env)).status, 404)
  assert.equal((await backupService(request(`/backups/${id}/download`), env)).status, 404)
})

test('reports failed and unavailable workflows without presenting a completed backup', async () => {
  const { env, bucket } = fixture()
  const failedId = 'b'.repeat(64)
  const unavailableId = 'c'.repeat(64)
  const reverse = String(9_999_999_999_999 - Number(createdAt)).padStart(13, '0')
  await bucket.put(`jobs/${reverse}-${failedId}.json`, '{}')
  await bucket.put(`jobs/${reverse}-${unavailableId}.json`, '{}')
  env.BACKUP_WORKFLOW = {
    get: async (jobId: string) => {
      if (jobId === unavailableId) throw new Error('workflow service unavailable')
      return { status: async () => ({ status: 'errored' }) }
    },
  } as unknown as BackupEnv['BACKUP_WORKFLOW']
  const result = await (await backupService(request('/backups'), env)).json() as { backups: Array<{ id: string; state: string }> }
  assert.deepEqual(result.backups.map(row => [row.id, row.state]), [[failedId, 'failed'], [unavailableId, 'unavailable']])
  assert.equal((await backupService(request(`/backups/${failedId}/download`), env)).status, 404)
})

test('does not follow redirects from the signed export URL', async () => {
  const { env } = fixture()
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith('https://api.cloudflare.com/')) return Response.json({ success: true, result: { result: { signed_url: 'https://download.example/backup.sql' } } })
    assert.equal(init?.redirect, 'manual')
    return new Response(null, { status: 302, headers: { location: 'https://other.example/' } })
  }
  await assert.rejects(finishExport(env,id,'checkpoint'), /download failed/)
})

test('a populated application SQL export survives backup verification and isolated restore', async () => {
  const { env } = fixture()
  const source = new DatabaseSync(':memory:')
  const restored = new DatabaseSync(':memory:')
  try {
    const { readdirSync, readFileSync } = await import('node:fs')
    const directory = new URL('../../worker/migrations/', import.meta.url)
    for (const file of readdirSync(directory).filter(name => name.endsWith('.sql')).sort()) source.exec(readFileSync(new URL(file,directory),'utf8'))
    source.exec(`
      INSERT INTO users(id,issuer,subject,email,role,version) VALUES ('backup-user','issuer','subject','backup@example.com','admin',3);
      INSERT INTO components(id,name,position,manual_status,version,updated_at) VALUES ('backup-component','Backup fixture',1,'operational',2,100);
      INSERT INTO incidents(id,title,status,impact,draft,created_at,updated_at) VALUES ('backup-incident','Backup outage','investigating','major',0,100,100);
      INSERT INTO incident_components(incident_id,component_id) VALUES ('backup-incident','backup-component');
      INSERT INTO endpoint_registry(endpoint_id,fingerprint) VALUES ('backup-endpoint','backup-fingerprint');
      INSERT INTO http_checks(id,component_id,endpoint_id,enabled,interval_minutes,expected_status,config_version,last_scheduled_at,last_result_at,last_status) VALUES ('backup-check','backup-component','backup-endpoint',1,1,200,2,60000,60001,'up');
      INSERT INTO http_check_results(check_id,config_version,scheduled_at,completed_at,status,http_status,latency_ms) VALUES ('backup-check',2,60000,60001,'up',200,5);
    `)
    // Construct an SQL export from the populated database, preserving the schema,
    // table contents and triggers. The remote D1 export transport is mocked.
    const objects = source.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all() as {type:string;name:string;sql:string}[]
    const quoteIdentifier = (value:string) => `"${value.replaceAll('"','""')}"`
    const dump = ['PRAGMA foreign_keys=OFF;', 'BEGIN TRANSACTION;']
    for (const object of objects.filter(item => item.type==='table')) {
      dump.push(`${object.sql};`)
      const table = quoteIdentifier(object.name)
      const columns = source.prepare(`PRAGMA table_info(${table})`).all() as {name:string}[]
      const fields = columns.map(column => quoteIdentifier(column.name))
      const rows = source.prepare(`SELECT ${fields.map(field => `quote(${field})`).join(',')} FROM ${table}`).all()
      for (const row of rows) dump.push(`INSERT INTO ${table} (${fields.join(',')}) VALUES (${Object.values(row).join(',')});`)
    }
    for (const object of objects.filter(item => item.type!=='table')) dump.push(`${object.sql};`)
    dump.push('COMMIT;')
    const exportSql = dump.join('\n')
    globalThis.fetch = async input => String(input).startsWith('https://api.cloudflare.com/')
      ? Response.json({success:true,result:{status:'complete',result:{signed_url:'https://download.example/application.sql'}}})
      : new Response(exportSql)
    await backupService(request('/backups','POST'),env)
    await finishExport(env,id,'checkpoint')
    assert.equal((await backupService(request(`/backups/${id}/verify`),env)).status,200)
    const response = await backupService(request(`/backups/${id}/download`),env)
    restored.exec(await response.text())
    const { resolveStorage } = await import('../../worker/src/storage/config.ts')
    const db = {
      prepare(sql:string) {
        let values:unknown[]=[]
        const statement = {
          bind(...bound:unknown[]) { values=bound; return statement },
          async first() { return restored.prepare(sql).get(...values as never[]) ?? null },
          async all() { return { results:restored.prepare(sql).all(...values as never[]) } },
        }
        return statement
      },
      async batch() { throw new Error('read-only restore fixture') },
    }
    const storage = resolveStorage({DB:db})
    assert.deepEqual((await storage.identities.list()).map(user => [user.id,user.role,user.version]), [['backup-user','admin',3]])
    assert.deepEqual((await storage.scheduler.endpointIdentities()).map(item => [item.endpoint_id,item.fingerprint]), [['backup-endpoint','backup-fingerprint']])
    assert.equal((await storage.records.incidents(false))[0]?.id,'backup-incident')
    assert.equal((await storage.records.checkHistory('backup-component','backup-fingerprint',0))[0]?.status,'up')
    assert.equal(await storage.records.alias('component','backup-component'), source.prepare("SELECT alias FROM entity_aliases WHERE entity_type='component' AND entity_id='backup-component'").get()?.['alias'])
  } finally { source.close(); restored.close() }
})
