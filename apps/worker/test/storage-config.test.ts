import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveStorage, StorageConfigurationError } from '../src/storage/config'
import worker, { scheduledFallback } from '../src/index'
import probe, { runChecks } from '../../probe/src/index'
import cas from '../../probe/src/cas-worker'

test('D1 is selected by default and invalid storage settings fail closed', async () => {
  let touched = false
  const db = {
    prepare() { touched = true; throw new Error('Unexpected database access') },
    async batch() { touched = true; throw new Error('Unexpected database access') },
  }
  assert.equal(typeof resolveStorage({ DB: db }).scheduler.enabledChecks, 'function')
  assert.equal(typeof resolveStorage({ DB: db, STATUS_STORAGE_BACKEND: 'd1' }).identities.findOrCreateIdentity, 'function')
  for (const invalid of ['', 'D1', 'other', null]) {
    assert.throws(() => resolveStorage({ DB: db, STATUS_STORAGE_BACKEND: invalid }), StorageConfigurationError)
  }
  assert.throws(() => resolveStorage({}), StorageConfigurationError)
  assert.throws(() => resolveStorage({ DB: { prepare() {} } }), StorageConfigurationError)
  const env = { DB: db, STATUS_STORAGE_BACKEND: 'other', ENDPOINTS: '[]' }
  const request = new Request('https://example.invalid/api/v1/auth/me')
  assert.equal((await worker.fetch(request, env as never)).status, 503)
  assert.equal((await worker.fetch(new Request('https://example.invalid/api/v1/auth/preview-verify'), env as never)).status, 503)
  assert.equal((await probe.fetch(new Request('https://example.invalid/test', { method: 'POST' }), env as never)).status, 503)
  assert.equal((await cas.fetch(new Request('https://example.invalid/check', { method: 'POST' }), env as never)).status, 503)
  await assert.rejects(() => runChecks(Date.now(), env as never), StorageConfigurationError)
  await assert.rejects(() => scheduledFallback({ ...env, FALLBACK_READY: 'true', FALLBACK_BUCKET: {} } as never), StorageConfigurationError)
  assert.equal(touched, false)
})
