import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { resolveStorage } from '../src/storage/config'

test('D1 storage preserves identities and fences scheduled observations', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response() } }', d1Databases: ['DB'] }))
  try {
    const db = await mf.getD1Database('DB') as unknown as D1Database
    const directory = new URL('../migrations/', import.meta.url)
    for (const file of readdirSync(directory).filter(name => name.endsWith('.sql')).sort()) {
      const sql = readFileSync(new URL(file, directory), 'utf8').replace(/^\s*--[^\n]*$/gm, '')
      const parts = sql.split(/(?=CREATE TRIGGER |DROP TRIGGER )/)
      const statements = parts.shift()!.split(';').map(value => value.trim()).filter(Boolean)
      statements.push(...parts.map(value => value.trim()).filter(Boolean))
      await db.batch(statements.map(statement => db.prepare(statement)))
    }
    const storage = resolveStorage({ DB: db })
    const identity = { issuer: 'https://access.example', subject: 'subject', email: 'first@example.com' }
    const user = await storage.identities.findOrCreateIdentity(identity, 'first-id')
    const updated = await storage.identities.findOrCreateIdentity({ ...identity, email: 'updated@example.com' }, 'second-id')
    assert.equal(updated.id, user.id)
    assert.equal(updated.email, 'updated@example.com')

    await db.prepare('INSERT INTO components(id,name,updated_at) VALUES (?,?,?)').bind('component', 'Service', 0).run()
    await db.prepare('INSERT INTO endpoint_registry(endpoint_id,fingerprint) VALUES (?,?)').bind('endpoint', 'original').run()
    await db.prepare('INSERT INTO http_checks(id,component_id,endpoint_id,enabled,interval_minutes,expected_status) VALUES (?,?,?,1,1,200)').bind('check', 'component', 'endpoint').run()
    const [check] = await storage.scheduler.enabledChecks()
    assert.ok(check)
    assert.deepEqual(await storage.scheduler.endpointIdentities(), [{ endpoint_id: 'endpoint', fingerprint: 'original' }])
    assert.deepEqual(await storage.scheduler.dependencies(), [])
    const result = { status: 'up', effectiveStatus: 'up', httpStatus: 200, latencyMs: 1, completedAt: 120000 } as const
    const endpoints = [{ id: 'endpoint', fingerprint: 'original' }]
    assert.equal(await storage.scheduler.saveResult(check, 'original', 120000, result, false, false, endpoints), true)
    assert.equal(await storage.scheduler.saveResult(check, 'original', 120000, result, false, false, endpoints), false)
    assert.equal(await storage.scheduler.saveResult(check, 'original', 60000, { ...result, status: 'down', effectiveStatus: 'down' }, false, false, endpoints), true)
    const latest = await db.prepare('SELECT last_status,last_scheduled_at FROM http_checks WHERE id=?').bind('check').first<{ last_status: string; last_scheduled_at: number }>()
    assert.deepEqual(latest, { last_status: 'up', last_scheduled_at: 120000 })
    await db.prepare('UPDATE endpoint_registry SET fingerprint=? WHERE endpoint_id=?').bind('changed', 'endpoint').run()
    assert.equal(await storage.scheduler.saveResult(check, 'original', 180000, result, false, false, endpoints), false)
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM http_check_results WHERE scheduled_at=?').bind(180000).first<{ count: number }>())?.count, 0)
    await storage.scheduler.purgeResultsBefore(120000)
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM http_check_results').first<{ count: number }>())?.count, 1)
  } finally {
    await mf.dispose()
  }
})
