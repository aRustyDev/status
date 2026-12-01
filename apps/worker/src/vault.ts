import { boundedBody } from './idempotency'
import { d1VaultStorage } from './storage/d1-vault'
import type { VaultActor, VaultStorage } from './storage/contract'

/** Local credentials are write-only at the API boundary. Names are metadata, never credentials. */
type Body = Record<string, unknown>
export class VaultError extends Error { constructor(readonly status: number, message: string) { super(message) } }
const fail = (status: number, message: string): never => { throw new VaultError(status, message) }
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })
export const vaultReady = (key: string | undefined): boolean => typeof key === 'string' && /^[0-9a-f]{64}$/i.test(key)
function randomId(): number {
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return bytes.reduce((id, byte) => id * 256 + byte, 0) || 1
}
function name(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) return fail(400, 'Invalid name')
  return value.trim()
}
function payload(body: Body, type: string): string {
  let data: unknown
  if (type === 'value') {
    if (typeof body.value !== 'string' || !body.value || body.value.length > 16000) return fail(400, 'Invalid secret value')
    data = { value: body.value }
  } else if (type === 'userpass') {
    const up = body.userpass
    if (!up || typeof up !== 'object' || Array.isArray(up) || Object.keys(up).some(k => !['username','password'].includes(k))) return fail(400, 'Invalid credentials')
    const {username, password} = up as Body
    if (typeof username !== 'string' || !username || username.length > 8000 || typeof password !== 'string' || !password || password.length > 8000) return fail(400, 'Invalid credentials')
    data = { username, password }
  } else if (type === 'json') {
    if (typeof body.json !== 'string' || body.json.length > 16000) return fail(400, 'Invalid JSON secret')
    try { data = JSON.parse(body.json) } catch { return fail(400, 'Invalid JSON secret') }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return fail(400, 'Invalid JSON secret')
  } else return fail(400, 'Invalid secret type')
  return JSON.stringify(data)
}
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
async function encrypt(key: string, vaultId: number, secretId: number, type: string, plain: string) {
  const raw = new Uint8Array(key.match(/../g)!.map(hex => parseInt(hex, 16)))
  const cipherKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const aad = new TextEncoder().encode(`status-vault-v1:${vaultId}:${secretId}:${type}`)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv:nonce, additionalData:aad}, cipherKey, new TextEncoder().encode(plain)))
  return { nonce: b64(nonce), ciphertext: b64(ciphertext) }
}
/** Persist a random authenticated sentinel once; concurrent initializers read the winner. */
export async function vaultKeyReadyFor(storage: VaultStorage, key: string | undefined): Promise<boolean> {
  if (!vaultReady(key)) return false
  try {
    let row = await storage.verifier()
    if (!row) {
      // Never bind a new key over existing ciphertext if the verifier is lost.
      const existing = await storage.hasSecrets()
      if (existing) return false
      const sealed = await encrypt(key!, 0, 0, 'key-check', 'status-vault-key-verifier-v1')
      await storage.initializeVerifier(sealed)
      row = await storage.verifier()
    }
    if (!row) return false
    const raw = new Uint8Array(key!.match(/../g)!.map(hex => parseInt(hex, 16)))
    const cipherKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt'])
    const bytes = (text: string) => Uint8Array.from(atob(text), character => character.charCodeAt(0))
    const plain = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes(row.nonce), additionalData:new TextEncoder().encode('status-vault-v1:0:0:key-check')}, cipherKey, bytes(row.ciphertext))
    return new TextDecoder().decode(plain) === 'status-vault-key-verifier-v1'
  } catch { return false }
}
export function vaultKeyReady(db: D1Database, key: string | undefined): Promise<boolean> {
  return vaultKeyReadyFor(d1VaultStorage(db), key)
}
const id = (value: string | undefined): number => {
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) return fail(404, 'Not found')
  return Number(value)
}
async function readBody(request: Request): Promise<Body> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return fail(415, 'Expected application/json')
  const text = await boundedBody(request, false)
  if (text.length > 32000) return fail(413, 'Request body too large')
  try { const value: unknown = JSON.parse(text); if (value && typeof value === 'object' && !Array.isArray(value)) return value as Body } catch { /* generic */ }
  return fail(400, 'Invalid JSON')
}
/** Called only after Access authentication, admin authorization and same-origin enforcement. */
export async function vaultApiForStorage(request: Request, storage: VaultStorage, key: string | undefined, actor: VaultActor, route: string): Promise<Response> {
  if (!(await vaultKeyReadyFor(storage,key))) return fail(503, 'Vault is unavailable')
  const suffix = route.slice('/admin/vaults'.length)
  const parts = suffix ? suffix.slice(1).split('/') : []
  if (parts.some(part => !part)) return fail(404, 'Not found')
  const method = request.method
  if (!parts.length && method === 'GET') return json(await storage.listVaults())
  if (!parts.length && method === 'POST') {
    const body = await readBody(request)
    if (Object.keys(body).some(k => !['name','type'].includes(k)) || (body.type !== undefined && body.type !== 'local')) return fail(400, 'Unsupported vault provider')
    const vaultId = randomId(), now = Date.now()
    return json(await storage.createVault(vaultId, name(body.name), now, actor),201)
  }
  const vaultId = id(parts[0])
  if (!await storage.vault(vaultId)) return fail(404,'Not found')
  if (parts.length === 1 && method === 'DELETE') {
    const deleted = await storage.deleteVault(vaultId, actor)
    if (!deleted) return fail(404,'Not found')
    return json({ok:true})
  }
  if (parts[1] !== 'secrets' || parts.length > 3) return fail(404,'Not found')
  if (parts.length === 2 && method === 'GET') return json(await storage.listSecrets(vaultId))
  if (parts.length === 2 && method === 'POST') {
    const body = await readBody(request), type = body.type
    if (typeof type !== 'string' || Object.keys(body).some(k => !['name','type','value','userpass','json'].includes(k))) return fail(400,'Invalid secret')
    const secretId = randomId(), now = Date.now(), encrypted = await encrypt(key!,vaultId,secretId,type,payload(body,type))
    return json(await storage.createSecret({ id: secretId, vaultId, name: name(body.name), type, sealed: encrypted, now, actor }),201)
  }
  const secretId = id(parts[2])
  const current = await storage.secretInfo(vaultId, secretId)
  if (!current) return fail(404,'Not found')
  if (method === 'DELETE') {
    const body = await readBody(request)
    if (Object.keys(body).some(k => k !== 'version') || !Number.isSafeInteger(body.version)) return fail(400,'Invalid version')
    if (body.version !== current.version) return fail(409,'Secret changed. Reload and try again.')
    if (!await storage.deleteSecret(vaultId, secretId, current.version, actor)) return fail(409,'Secret changed. Reload and try again.')
    return json({ok:true})
  }
  if (method === 'PATCH') {
    const body = await readBody(request)
    if (!Number.isSafeInteger(body.version) || body.version !== current.version) return fail(409,'Secret changed. Reload and try again.')
    if (Object.keys(body).some(k => !['version','value','userpass','json'].includes(k))) return fail(400,'Invalid secret')
    const encrypted = await encrypt(key!,vaultId,secretId,current.type,payload(body,current.type))
    const rotated = await storage.rotateSecret({ vaultId, secretId, version: current.version, sealed: encrypted, now: Date.now(), actor })
    if (!rotated.updated) return fail(409,'Secret changed. Reload and try again.')
    return json(rotated.record)
  }
  return fail(404,'Not found')
}

/** Compatibility entry point for callers that already hold a D1 binding. */
export function vaultApi(request: Request, db: D1Database, key: string | undefined, actor: VaultActor, route: string): Promise<Response> {
  return vaultApiForStorage(request, d1VaultStorage(db), key, actor, route)
}
