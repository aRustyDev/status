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
  auditDelta: number
  incidentDelta: number
}

// Keep fixture IDs, order, types and statuses while removing generated values.
export function normalize(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map(item => normalize(item))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, normalize(item, name)]))
  }
  if (value === null || value === undefined) return value
  if (/email|subject|issuer|token|password/i.test(key)) return '<redacted>'
  if (/^(createdAt|updatedAt|startedAt|startsAt|endsAt|postedAt|serverTime|lastCheckedAt|timestamp|resolvedAt|generatedAt)$/i.test(key)) return '<time>'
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

export async function writeCapture(file: string | undefined, value: unknown): Promise<void> {
  if (file) await writeFile(file, `${JSON.stringify(value, null, 2)}\n`)
}
