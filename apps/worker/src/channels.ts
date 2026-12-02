import { boundedBody } from './idempotency'
import { endpointFingerprint } from './endpoint-config'
import { channelEndpoints, sendChannel, type ChannelEnvironment } from './channels-runtime'
import { vaultKeyReadyFor } from './vault'
import { resolveStorage } from './storage/config'
import type { ChannelCheckSnapshot } from './storage/contract'
import { emailChannelFingerprint, emailDestinations, emailReady, type EmailChannelEnv } from './email-channel'

type Actor = { id: string; email: string; version: number }
type Body = Record<string, unknown>
export class ChannelError extends Error { constructor(readonly status:number, message:string) { super(message) } }
const fail = (status:number,message:string):never => { throw new ChannelError(status,message) }
const json = (body:unknown,status=200) => Response.json(body,{status,headers:{'Cache-Control':'no-store'}})
const commonKeys = ['name','type','enabled','checkIds','expectedChecks','expectedCheckIds','expectedAssociationVersion','version']

async function body(request:Request):Promise<Body> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return fail(415,'Expected application/json')
  const text = await boundedBody(request,false)
  if (text.length>16_000) return fail(413,'Request body too large')
  try { const value:unknown=JSON.parse(text); if (value && typeof value==='object' && !Array.isArray(value)) return value as Body } catch { /* generic */ }
  return fail(400,'Invalid JSON')
}
function checkedVersion(value:unknown):number {
  if (!Number.isSafeInteger(value) || Number(value)<1) return fail(400,'Invalid version')
  return Number(value)
}
function associationVersion(value:unknown):number {
  if (!Number.isSafeInteger(value) || Number(value)<0) return fail(400,'Invalid association version')
  return Number(value)
}
/** The caller enforces Access, admin role and same-origin mutations. */
export async function channelApi(request:Request, env:ChannelEnvironment, actor:Actor, route:string):Promise<Response> {
  const method=request.method, storage=resolveStorage(env)
  if (env.CHANNELS_READY !== 'true' || (!channelEndpoints(env.CHANNEL_ENDPOINTS).size && !emailReady(env as ChannelEnvironment & EmailChannelEnv))) return fail(503,'Notifications are unavailable')
  if (route==='/admin/notifications/destinations' && method==='GET') return json([...channelEndpoints(env.CHANNEL_ENDPOINTS).values()].map(({id,name})=>({id,name})))
  if (route==='/admin/notifications/email-destinations' && method==='GET') {
    if (!emailReady(env as ChannelEnvironment & EmailChannelEnv)) return fail(503,'Email notifications are unavailable')
    return json([...emailDestinations((env as ChannelEnvironment & EmailChannelEnv).EMAIL_DESTINATIONS).values()].map(({id,name})=>({id,name})))
  }
  if (route==='/admin/notifications/checks' && method==='GET') return json(await storage.channels.checks())
  if (route==='/admin/notifications/channels' && method==='GET') return json(await storage.channels.list())
  if (route==='/admin/notifications/deliveries' && method==='GET') {
    const rows=await storage.channels.deliveries()
    return json(rows.map(row=>({...row,errorCode:row.errorCode==='unavailable'||row.errorCode==='delivery_failed'?row.errorCode:null})))
  }
  const match=/^\/admin\/notifications\/channels(?:\/([a-f0-9-]{36}))?(?:\/(test))?$/.exec(route)
  if (!match) return fail(404,'Not found')
  const channelId=match[1], action=match[2]
  if (channelId && action==='test' && method==='POST') {
    const input=await body(request)
    if (Object.keys(input).some(k=>k!=='version')) return fail(400,'Invalid test request')
    const version=checkedVersion(input.version)
    if (!await storage.channels.exists(channelId,version)) return fail(409,'Channel changed. Reload and try again.')
    await storage.channels.auditTest(channelId,actor)
    const result=await sendChannel(env,channelId,version,{},false)
    try {
      if (!await storage.channels.recordTest(channelId,version,result)) console.error(JSON.stringify({event:'notification_test_history_record_failed'}))
    } catch {
      // The provider has already been called; report its result even if history is unavailable.
      console.error(JSON.stringify({event:'notification_test_history_record_failed'}))
    }
    if (result==='unavailable') return fail(409,'Channel credential or destination is unavailable')
    if (result!=='sent') return fail(502,'Channel test failed')
    return json({ok:true})
  }
  if (!action && channelId && method==='DELETE') {
    const input=await body(request)
    if (Object.keys(input).some(k=>!['version','expectedAssociationVersion'].includes(k))) return fail(400,'Invalid request')
    const version=checkedVersion(input.version), association=associationVersion(input.expectedAssociationVersion)
    if (!await storage.channels.delete(channelId,version,association,actor)) return fail(409,'Channel changed. Reload and try again.')
    return json({ok:true})
  }
  if (action || (method!=='POST' && method!=='PATCH') || (method==='POST' && channelId) || (method==='PATCH' && !channelId)) return fail(404,'Not found')
  const input=await body(request)
  const type=input.type ?? 'webhook'
  if (type!=='webhook' && type!=='email') return fail(400,'Unsupported channel type')
  const allowedKeys = type==='email' ? [...commonKeys,'recipientId'] : [...commonKeys,'endpointId','vaultId','secretId']
  if (Object.keys(input).some(k=>!allowedKeys.includes(k))) return fail(400,'Invalid channel')
  const validChecks = (value:unknown): value is string[] => Array.isArray(value) && value.every(x=>typeof x==='string' && /^[a-f0-9-]{36}$/.test(x)) && new Set(value).size===value.length
  if (typeof input.name!=='string' || !input.name.trim() || input.name.length>100 || typeof input.enabled!=='boolean' || !validChecks(input.checkIds)) return fail(400,'Invalid channel')
  const checks=input.checkIds
  const snapshots=input.expectedChecks
  if (snapshots===undefined) return fail(409,'Monitor choices are out of date. Refresh the page and try again.')
  if (!Array.isArray(snapshots) || snapshots.length!==checks.length || snapshots.some((value:unknown) => {
    if (!value || typeof value!=='object' || Array.isArray(value)) return true
    const snapshot=value as Body
    return Object.keys(snapshot).some(key=>!['id','componentId','version'].includes(key)) || typeof snapshot.id!=='string' || !checks.includes(snapshot.id) || typeof snapshot.componentId!=='string' || !snapshot.componentId || snapshot.componentId.length>100 || !Number.isSafeInteger(snapshot.version) || Number(snapshot.version)<1
  }) || new Set(snapshots.map((value:Body)=>value.id)).size!==checks.length) return fail(400,'Invalid monitor snapshot')
  if ((method==='PATCH' && !validChecks(input.expectedCheckIds)) || (method==='POST' && (input.expectedCheckIds!==undefined || input.expectedAssociationVersion!==undefined))) return fail(400,'Invalid channel snapshot')
  // Before the association limit existed a channel could acquire more than
  // 20 checks through monitor edits. Allow those links to be retained or
  // reduced, but never add new links while the channel is over the limit.
  if (checks.length>20 && (method==='POST' || !checks.every(check => (input.expectedCheckIds as string[]).includes(check)))) return fail(400,'A channel can be assigned to at most 20 monitors')
  const expectedAssociation = method==='PATCH' ? associationVersion(input.expectedAssociationVersion) : 0
  let endpointId='', fingerprint='', vaultId=0, secretId=0, recipientId:string | null=null, emailFingerprint:string | null=null
  if (type==='webhook') {
    if (!await vaultKeyReadyFor(storage.vault,env.VAULT_ENCRYPTION_KEY)) return fail(503,'Vault is unavailable')
    if (typeof input.endpointId!=='string' || !Number.isSafeInteger(input.vaultId) || Number(input.vaultId)<1 || !Number.isSafeInteger(input.secretId) || Number(input.secretId)<1) return fail(400,'Invalid channel')
    const endpoint=channelEndpoints(env.CHANNEL_ENDPOINTS).get(input.endpointId)
    if (!endpoint) return fail(400,'Unknown approved destination')
    if (!await storage.auxiliary.secretExists(Number(input.vaultId),Number(input.secretId),'value')) return fail(400,'Select an available Secure Value secret')
    endpointId=input.endpointId; fingerprint=await endpointFingerprint(endpoint); vaultId=Number(input.vaultId); secretId=Number(input.secretId)
  } else {
    const emailEnv=env as ChannelEnvironment & EmailChannelEnv
    if (!emailReady(emailEnv)) return fail(503,'Email notifications are unavailable')
    if (typeof input.recipientId!=='string') return fail(400,'Select an approved email destination')
    const destination=emailDestinations(emailEnv.EMAIL_DESTINATIONS).get(input.recipientId)
    if (!destination) return fail(400,'Select an approved email destination')
    recipientId=destination.id; emailFingerprint=await emailChannelFingerprint(emailEnv.EMAIL_FROM!,destination.address)
  }
  for (const check of checks) if (!await storage.channels.checkAvailable(check)) return fail(400,'Select available local monitors')
  const now=Date.now(), id=channelId ?? crypto.randomUUID()
  const version=method==='PATCH' ? checkedVersion(input.version) : 0
  if (method==='POST' && input.version!==undefined) return fail(400,'Invalid channel')
  const before = method==='PATCH' ? await storage.channels.editState(id,version) : null
  // A rename preserves deliveries for retained checks only. Removed checks
  // are cancelled by the unlink trigger; new checks begin without history.
  const carryQueued = !!before && before.name!==input.name.trim() && before.channel_type===type && before.endpoint_id===endpointId && before.endpoint_fingerprint===fingerprint && before.vault_id===vaultId && before.secret_id===secretId && before.enabled===(input.enabled?1:0) && before.recipient_id===recipientId && before.email_fingerprint===emailFingerprint
  let saved: boolean
  try {
    saved=await storage.channels.save({ id, actor, checks, type, endpointId, fingerprint, vaultId, secretId, recipientId, emailFingerprint, now, version, expectedAssociation, carryQueued, creating:method==='POST', name:input.name.trim(), enabled:input.enabled, expectedCheckIds:(input.expectedCheckIds as string[] | undefined) ?? [], snapshots:snapshots as ChannelCheckSnapshot[] })
  } catch (error) {
    if (error instanceof Error && error.message.includes('notification channel monitor limit reached')) return fail(409,'A channel can be assigned to at most 20 monitors. Remove an assignment before adding another.')
    throw error
  }
  if (!saved) return fail(409,method==='POST'?'Channel limit reached or a monitor changed. Reload and try again.':'Channel or monitor changed. Reload and try again.')
  return json((await storage.channels.list()).find(row=>row.id===id),method==='POST'?201:200)
}
