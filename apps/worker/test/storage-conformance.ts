import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ApplicationStorage, Check } from '../src/storage/contract'

/** Each backend supplies isolated data and a way to inject an audit failure. */
export interface StorageContractFixture {
  storage: ApplicationStorage
  operator(): Promise<{ id: string; version: number; role: string; email: string }>
  rejectAuditFor(email: string): Promise<void>
  seedCheck(componentId: string): Promise<Check>
  changeEndpointFingerprint(): Promise<void>
  close(): Promise<void>
}

export function storageConformance(name: string, create: () => Promise<StorageContractFixture>): void {
  test(`${name} storage satisfies atomicity, retries, concurrency and scheduler fencing`, async () => {
    const fixture = await create()
    try {
      const { storage } = fixture
      const actor = await fixture.operator()
      const receipt = { actor, key: 'contract-retry', storageKey: 'contract-retry', hash: 'same-intent', expiresAt: Date.now() + 60_000 }
      const input = { name: 'Contract component', status: 'operational', position: 0, actorEmail: actor.email, now: 1, receipt }
      const [first, replay] = await Promise.all([
        storage.components.create({ ...input, id: 'contract-one' }),
        storage.components.create({ ...input, id: 'contract-two' }),
      ])
      const winner = first ?? replay
      assert.ok(winner?.result_id)
      assert.equal([first, replay].filter(item => item === null).length, 1)
      assert.ok(await storage.components.get(winner.result_id))
      await assert.rejects(storage.components.create({ ...input, id: 'conflicting-intent', receipt: { ...receipt, hash: 'different' } }))
      const updates = await Promise.allSettled([
        storage.components.update({ ...input, id: winner.result_id, name: 'First', version: 1, receipt: null }),
        storage.components.update({ ...input, id: winner.result_id, name: 'Second', version: 1, receipt: null }),
      ])
      assert.equal(updates.filter(result => result.status === 'fulfilled').length, 1)
      assert.equal(updates.filter(result => result.status === 'rejected').length, 1)
      await fixture.rejectAuditFor('rollback@example.com')
      const failedReceipt = { ...receipt, key: 'rolled-back', storageKey: 'rolled-back' }
      await assert.rejects(storage.components.create({ ...input, id: 'rolled-back', actorEmail: 'rollback@example.com', receipt: failedReceipt }))
      assert.equal(await storage.components.get('rolled-back'), null)
      assert.equal(await storage.receipts.find(failedReceipt), null)
      const check = await fixture.seedCheck(winner.result_id)
      const result = { status: 'up', effectiveStatus: 'up', httpStatus: 200, latencyMs: 1, completedAt: 120001 } as const
      const endpoints = [{ id: check.endpoint_id, fingerprint: 'original' }]
      assert.equal(await storage.scheduler.saveResult(check, 'original', 120000, result, false, false, endpoints), true)
      assert.equal(await storage.scheduler.saveResult(check, 'original', 120000, result, false, false, endpoints), false)
      await fixture.changeEndpointFingerprint()
      assert.equal(await storage.scheduler.saveResult(check, 'original', 180000, result, false, false, endpoints), false)
    } finally { await fixture.close() }
  })
}
