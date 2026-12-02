import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { resolveStorage } from '../src/storage/config'
import { storageConformance } from './storage-conformance'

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

    await db.prepare("UPDATE users SET role='operator' WHERE id=?").bind(user.id).run()
    const receipt = { actor: { id: user.id, role: 'operator', version: user.version }, key: 'test-key', storageKey: 'test-key', hash: 'request-hash', expiresAt: Date.now() + 60_000 }
    const component = { name: 'Idempotent fixture', status: 'operational', position: 0, actorEmail: updated.email, now: 1, receipt }
    const [first, duplicate] = await Promise.all([
      storage.components.create({ ...component, id: 'created-one' }),
      storage.components.create({ ...component, id: 'created-two' }),
    ])
    assert.equal([first, duplicate].filter(value => value === null).length, 1)
    const replay = first ?? duplicate
    assert.ok(replay?.result_id)
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM components WHERE name='Idempotent fixture'").first<{ n: number }>())?.n, 1)
    await assert.rejects(storage.components.create({ ...component, id: 'conflict', receipt: { ...receipt, hash: 'different-hash' } }), /different request/)
    const createdId = replay.result_id
    const changes = await Promise.allSettled([
      storage.components.update({ ...component, receipt: null, id: createdId, name: 'First edit', version: 1 }),
      storage.components.update({ ...component, receipt: null, id: createdId, name: 'Competing edit', version: 1 }),
    ])
    assert.equal(changes.filter(change => change.status === 'fulfilled').length, 1)
    assert.equal(changes.filter(change => change.status === 'rejected').length, 1)
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE entity_id=? AND action='update'").bind(createdId).first<{ n: number }>())?.n, 1)
    const adminA = await storage.identities.findOrCreateIdentity({ issuer: 'https://access.example', subject: 'admin-a', email: 'admin-a@example.com' }, 'admin-a')
    const adminB = await storage.identities.findOrCreateIdentity({ issuer: 'https://access.example', subject: 'admin-b', email: 'admin-b@example.com' }, 'admin-b')
    await db.prepare("UPDATE users SET role='admin' WHERE id IN (?,?)").bind(adminA.id, adminB.id).run()
    const competingDemotions = await Promise.allSettled([
      storage.identities.updateRole({ id: adminA.id, role: 'viewer', version: 1, actor: { ...adminB, role: 'admin' }, receipt: null }),
      storage.identities.updateRole({ id: adminB.id, role: 'viewer', version: 1, actor: { ...adminA, role: 'admin' }, receipt: null }),
    ])
    assert.equal(competingDemotions.filter(item => item.status === 'fulfilled').length, 1)
    assert.equal((await storage.identities.list()).filter(item => item.role === 'admin').length, 1)
    await db.prepare("CREATE TRIGGER test_reject_audit BEFORE INSERT ON audit_events WHEN NEW.actor_email='rollback@example.com' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END").run()
    await assert.rejects(storage.components.create({ ...component, id: 'rolled-back', actorEmail: 'rollback@example.com', receipt: null }))
    assert.equal(await storage.components.get('rolled-back'), null)
    await db.prepare('DROP TRIGGER test_reject_audit').run()
    const monitor = { id: 'created-monitor', componentId: createdId, endpointId: 'endpoint', enabled: false, intervalMinutes: 1 as const, expectedStatus: 200, actorEmail: updated.email, receipt: null }
    assert.equal(await storage.monitors.create(monitor), null)
    assert.equal((await storage.monitors.configuration(monitor.id))?.version, 1)
    assert.equal(await storage.monitors.update({ ...monitor, expectedStatus: 204, version: 1 }), null)
    await assert.rejects(storage.monitors.update({ ...monitor, version: 1 }), /changed/)
    assert.equal(await storage.monitors.updateAdvanced({ id: monitor.id, version: 2, advancedConfig: '{"timeoutMs":1000}', unchanged: false, actorEmail: updated.email, receipt: null }), null)
    assert.equal((await storage.monitors.configuration(monitor.id))?.version, 3)
    const editorReceipt = { ...receipt, key: 'editor-key', storageKey: 'editor-key', hash: 'editor-hash' }
    const editor = { componentId: 'editor-component', creating: true, componentVersion: 0, name: 'Editor fixture', manualStatus: 'operational', position: 0, tags: '[]', actor: { ...updated, role: 'operator' as const }, receipt: editorReceipt, current: null, check: null }
    const createdEditor = await storage.monitors.saveEditor(editor)
    assert.equal(createdEditor.result_id, editor.componentId)
    assert.equal(createdEditor.result_alias, await storage.records.alias('component', editor.componentId))
    assert.equal((await storage.monitors.saveEditor({ ...editor, componentId: 'duplicate-editor' })).result_id, editor.componentId)
    const editReceipt = { ...editorReceipt, key: 'edit-key', storageKey: 'edit-key', hash: 'edit-hash' }
    const changedEditor = await storage.monitors.saveEditor({ ...editor, creating: false, componentVersion: 1, name: 'Edited fixture', receipt: editReceipt })
    assert.equal(changedEditor.result_version, 2)
    const staleEditor = { ...editor, creating: false, componentVersion: 1, receipt: { ...editReceipt, key: 'stale-key', storageKey: 'stale-key' } }
    await assert.rejects(storage.monitors.saveEditor(staleEditor), /changed/)

    await db.prepare('INSERT INTO components(id,name,updated_at) VALUES (?,?,?)').bind('component', 'Service', 0).run()
    await db.prepare('INSERT INTO incidents(id,title,status,impact,draft,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .bind('incident', 'Existing incident', 'investigating', 'minor', 0, 10, 10).run()
    await db.prepare('INSERT INTO incident_components(incident_id,component_id) VALUES (?,?)').bind('incident', 'component').run()
    await db.prepare('INSERT INTO maintenance(id,name,starts_at,ends_at,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .bind('maintenance', 'Existing maintenance', 10, 20, 1, 1).run()
    await db.prepare('INSERT INTO audit_events(id,actor_email,action,entity_type,entity_id,created_at,details) VALUES (?,?,?,?,?,?,?)')
      .bind('audit', 'operator@example.com', 'update', 'incident', 'incident', 10, '{}').run()
    const incidents = await storage.records.incidents(false)
    assert.equal(incidents[0]?.id, 'incident')
    assert.deepEqual(incidents[0]?.componentIds, ['component'])
    assert.equal((await storage.records.maintenance(false, 15))[0]?.state, 'active')
    assert.equal((await storage.records.auditPage({ from: 0, to: 100, page: 1, limit: 10, userEmail: 'operator@example.com' })).entries[0]?.id, 'audit')
    assert.equal((await storage.records.auditPage({ from: 0, to: 100, page: 1, limit: 10, userEmail: '%' })).total, 0)
    const incidentReceipt = { ...receipt, key: 'incident-key', storageKey: 'incident-key', hash: 'incident-hash' }
    const incident = { id: 'new-incident', title: 'New incident', impact: 'major', status: 'investigating', draft: true, body: 'Opening', componentIds: ['component'], now: 101, actorEmail: updated.email, receipt: incidentReceipt, includeAlias: true }
    assert.equal(await storage.records.createIncident(incident), null)
    const incidentReplay = await storage.records.createIncident({ ...incident, id: 'another-incident' })
    assert.equal(incidentReplay?.result_id, incident.id)
    assert.equal(incidentReplay?.result_alias, await storage.records.alias('incident', incident.id))
    const state = await storage.records.getIncident(incident.id)
    assert.ok(state)
    const update = { ...state, id: incident.id, version: 1, now: 102, actorEmail: updated.email, receipt: null, event: 'timeline_update' as const, updateBody: 'Investigating further' }
    const incidentUpdates = await Promise.allSettled([storage.records.updateIncident(update), storage.records.updateIncident(update)])
    assert.equal(incidentUpdates.filter(item => item.status === 'fulfilled').length, 1)
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM incident_updates WHERE incident_id=?').bind(incident.id).first<{ n: number }>())?.n, 2)
    const maintenance = { id: 'new-maintenance', name: 'New window', description: '', startsAt: 200, endsAt: 300, componentIds: ['component'], now: 103, actorEmail: updated.email, receipt: null }
    assert.equal(await storage.records.createMaintenance(maintenance), null)
    const maintenanceState = await storage.records.getMaintenance(maintenance.id)
    assert.ok(maintenanceState)
    assert.equal(await storage.records.updateMaintenance({ ...maintenanceState, id: maintenance.id, version: 1, event: 'cancel', cancelled: 1, now: 104, actorEmail: updated.email, receipt: null }), null)
    await assert.rejects(storage.records.updateMaintenance({ ...maintenanceState, id: maintenance.id, version: 1, event: 'cancel', cancelled: 1, now: 104, actorEmail: updated.email, receipt: null }), /changed/)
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

test('a populated D1 installation retains records and identities through migration and adapter selection', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response() } }', d1Databases: ['DB'] }))
  try {
    const db = await mf.getD1Database('DB') as unknown as D1Database
    const directory = new URL('../migrations/', import.meta.url)
    const migrations = readdirSync(directory).filter(name => name.endsWith('.sql')).sort()
    async function apply(file: string) {
      const sql = readFileSync(new URL(file, directory), 'utf8').replace(/^\s*--[^\n]*$/gm, '')
      const parts = sql.split(/(?=CREATE TRIGGER |DROP TRIGGER )/)
      const statements = parts.shift()!.split(';').map(value => value.trim()).filter(Boolean)
      statements.push(...parts.map(value => value.trim()).filter(Boolean))
      await db.batch(statements.map(statement => db.prepare(statement)))
    }
    for (const file of migrations.slice(0, 4)) await apply(file)
    await db.batch([
      db.prepare('INSERT INTO users (id,issuer,subject,email,role,version) VALUES (?,?,?,?,?,?)').bind('legacy-user', 'issuer', 'subject', 'old@example.com', 'admin', 3),
      db.prepare('INSERT INTO components (id,name,position,manual_status,version,updated_at) VALUES (?,?,?,?,?,?)').bind('legacy-component', 'Legacy', 1, 'operational', 5, 100),
      db.prepare('INSERT INTO incidents (id,title,status,impact,draft,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').bind('legacy-incident', 'Legacy outage', 'investigating', 'major', 0, 100, 100),
      db.prepare('INSERT INTO incident_components (incident_id,component_id) VALUES (?,?)').bind('legacy-incident', 'legacy-component'),
      db.prepare('INSERT INTO endpoint_registry (endpoint_id,fingerprint) VALUES (?,?)').bind('legacy-endpoint', 'legacy-fingerprint'),
      db.prepare('INSERT INTO http_checks (id,component_id,endpoint_id,enabled,interval_minutes,expected_status,config_version,last_scheduled_at,last_result_at,last_status) VALUES (?,?,?,?,?,?,?,?,?,?)').bind('legacy-check', 'legacy-component', 'legacy-endpoint', 1, 1, 200, 2, 60000, 60001, 'up'),
      db.prepare('INSERT INTO http_check_results (check_id,config_version,scheduled_at,completed_at,status,http_status,latency_ms) VALUES (?,?,?,?,?,?,?)').bind('legacy-check', 2, 60000, 60001, 'up', 200, 5),
      db.prepare('INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details) VALUES (?,?,?,?,?,?,?)').bind('legacy-audit', 'old@example.com', 'create', 'incident', 'legacy-incident', 100, '{}'),
    ])
    const aliases = (await db.prepare('SELECT alias,entity_type,entity_id FROM entity_aliases ORDER BY alias').all()).results
    for (const file of migrations.slice(4)) await apply(file)
    assert.deepEqual((await db.prepare('SELECT alias,entity_type,entity_id FROM entity_aliases ORDER BY alias').all()).results, aliases)
    const storage = resolveStorage({ DB: db })
    const user = await storage.identities.findOrCreateIdentity({ issuer: 'issuer', subject: 'subject', email: 'new@example.com' }, 'new-id')
    assert.deepEqual({ id: user.id, role: user.role, version: user.version }, { id: 'legacy-user', role: 'admin', version: 3 })
    assert.deepEqual(await storage.scheduler.endpointIdentities(), [{ endpoint_id: 'legacy-endpoint', fingerprint: 'legacy-fingerprint' }])
    assert.equal((await storage.records.incidents(false))[0]?.id, 'legacy-incident')
    assert.equal((await storage.records.auditPage({ from: 0, to: 200, page: 1, limit: 10 })).entries[0]?.id, 'legacy-audit')
    assert.equal((await storage.records.checkHistory('legacy-component', 'legacy-fingerprint', 0))[0]?.status, 'up')
    const check = (await storage.scheduler.enabledChecks())[0]!
    assert.equal(check.id, 'legacy-check')
    assert.equal(check.config_version, 2)
    assert.equal(await storage.scheduler.saveResult(check, 'wrong-fingerprint', 120000, { status: 'down', effectiveStatus: 'down', httpStatus: 503, latencyMs: 2, completedAt: 120001 }, false, false, []), false)
  } finally {
    await mf.dispose()
  }
})

// The same contract suite can be registered by future adapters with their own
// fixture setup, fault injection, and teardown.
storageConformance('D1', async () => {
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
    return {
      storage,
      async operator() {
        const user = await storage.identities.findOrCreateIdentity({ issuer: 'issuer', subject: 'contract-operator', email: 'operator@example.com' }, 'contract-operator')
        await db.prepare("UPDATE users SET role='operator' WHERE id=?").bind(user.id).run()
        return { ...user, role: 'operator' }
      },
      async rejectAuditFor(email) {
        assert.equal(email, 'rollback@example.com')
        await db.prepare("CREATE TRIGGER contract_reject_audit BEFORE INSERT ON audit_events WHEN NEW.actor_email='rollback@example.com' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END").run()
      },
      async seedCheck(componentId) {
        await db.prepare('INSERT INTO endpoint_registry(endpoint_id,fingerprint) VALUES (?,?)').bind('contract-endpoint', 'original').run()
        await db.prepare('INSERT INTO http_checks(id,component_id,endpoint_id,enabled,interval_minutes,expected_status) VALUES (?,?,?,1,1,200)').bind('contract-check',componentId,'contract-endpoint').run()
        const [check] = await storage.scheduler.enabledChecks()
        assert.ok(check)
        return check
      },
      async changeEndpointFingerprint() { await db.prepare('UPDATE endpoint_registry SET fingerprint=? WHERE endpoint_id=?').bind('changed','contract-endpoint').run() },
      close: () => mf.dispose(),
    }
  } catch (error) { await mf.dispose(); throw error }
})
