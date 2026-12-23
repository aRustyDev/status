import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localPublicationRelay, publicationApplicationId } from '../src/publication-relay.ts'

test('inert publication stays local and excludes the relay even with conflicting bindings', () => {
  const fixture = { LOCAL_PUBLICATION_OUTBOX_ONLY: 'true' }
  const local = { ...fixture, DEPLOYMENT_ENVIRONMENT: 'local' }
  const conflicting = {
    ...local,
    LOCAL_AETHERSPRITE_APPLICATION_ID: crypto.randomUUID(),
    LOCAL_AETHERSPRITE_TOKEN: 'x'.repeat(43),
    LOCAL_AETHERSPRITE: { fetch: () => assert.fail('No transport allowed') } as never,
  }
  for (const env of [local, conflicting]) {
    assert.equal(publicationApplicationId(env), 'local-disabled')
    assert.equal(localPublicationRelay(env), undefined)
  }
  for (const env of [fixture, { DEPLOYMENT_ENVIRONMENT: 'local' },
    { ...conflicting, DEPLOYMENT_ENVIRONMENT: 'staging' }, { ...conflicting, DEPLOYMENT_ENVIRONMENT: 'production' }]) {
    assert.equal(publicationApplicationId(env), undefined)
    assert.equal(localPublicationRelay(env), undefined)
  }
})
