import assert from 'node:assert/strict'
import { test } from 'node:test'
import { responseBody, responseRawBody } from './capture'

test('sanitizes JSON wire values without changing formatting or structure', () => {
  const original = String.raw` { "email" : "reader@example.test", "items" : [null, {"createdAt":42,"key":"generated","label":"a\"b","url":"https://example.test"}], "uuid":"01234567-89ab-cdef-0123-456789abcdef", "createdAt": null, "number": 1e+3 } `
  const expected = String.raw` { "email" : "<redacted>", "items" : [null, {"createdAt":"<time>","key":"<generated>","label":"a\"b","url":"<generated>"}], "uuid":"<uuid>", "createdAt": null, "number": 1e+3 } `
  const actual = responseRawBody(original, 'application/json')
  assert.equal(actual, expected)
  assert.deepEqual(JSON.parse(actual), responseBody(original, 'application/json'))
})

test('sanitizes a nested rawBody field like any other JSON field', () => {
  const original = '{"rawBody":{"password":"secret"},"duplicates":1,"duplicates":2}'
  const expected = '{"rawBody":{"password":"<redacted>"},"duplicates":1,"duplicates":2}'
  assert.equal(responseRawBody(original, 'application/json'), expected)
})
