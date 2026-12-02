import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

export type Observation = {
  role: string
  kind: string
  method: string
  path: string
  status: number
  location: string | null
  contentType: string | null
  body: unknown
  rawBody: string
  auditDelta: number
  incidentDelta: number
}

export function assertBrowserReplay(calls: string[], observations: Observation[], role: string, streamingCalls: string[] = []): void {
  const replayed = new Set(observations.filter(row => row.role === role && row.kind === 'canonical')
    .map(row => `${row.method} ${row.path}`))
  for (const call of calls) {
    assert(replayed.has(call) || streamingCalls.includes(call), `Missing canonical replay for ${role}: ${call}`)
  }
}

// Keep fixture IDs, order, types and statuses while removing generated values.
export function normalize(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map(item => normalize(item))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, normalize(item, name)]))
  }
  if (value === null || value === undefined) return value
  if (/email|subject|issuer|token|password/i.test(key)) return '<redacted>'
  if (/^(createdAt|updatedAt|date|startedAt|startsAt|endsAt|postedAt|serverTime|lastCheckedAt|timestamp|resolvedAt|generatedAt)$/i.test(key)) return '<time>'
  if (key === 'key' || key === 'url') return '<generated>'
  if (typeof value === 'string') {
    return value.replace(/(\/api\/v1\/hook\/)[a-zA-Z0-9_-]+/g, '$1<redacted>')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
      .replace(/https?:\/\/127\.0\.0\.1:\d+/g, '<origin>')
      .replace(/https?:\/\/board\.test/g, '<origin>')
  }
  return value
}

export function responseBody(text: string, contentType: string | null): unknown {
  if (contentType?.includes('application/json')) return normalize(JSON.parse(text))
  return normalize(text)
}

// Preserve the wire formatting while replacing the same sensitive and unstable
// values used in the structured body. JSON tokens are processed individually so
// whitespace, property order and duplicate properties are left intact.
export function responseRawBody(text: string, contentType: string | null): string {
  if (!contentType?.includes('application/json')) return normalize(text) as string
  let key = ''
  let previousEnd = 0
  const tokenPattern = /"(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g
  const rawBody = text.replace(tokenPattern, (token: string, offset: number) => {
    const gap = text.slice(previousEnd, offset)
    previousEnd = offset + token.length
    if (token.startsWith('"') && /^\s*:/.test(text.slice(previousEnd))) {
      key = JSON.parse(token) as string
      return token
    }
    if (gap.includes('[') || gap.includes('{')) key = ''
    const original: unknown = JSON.parse(token)
    const value = normalize(original, key)
    key = ''
    return Object.is(value, original) ? token : JSON.stringify(value)
  })
  if (JSON.stringify(JSON.parse(rawBody)) !== JSON.stringify(responseBody(text, contentType))) {
    throw new Error('Sanitized wire body does not match the structured response')
  }
  return rawBody
}

export async function writeCapture(file: string | undefined, value: unknown): Promise<void> {
  if (file) await writeFile(file, `${JSON.stringify(value, null, 2)}\n`)
}
