import { boundedBody } from './idempotency'
import { endpointFingerprint } from './endpoint-config'
import { actionEndpoints, type ActionEnvironment } from './actions-runtime'
import { vaultKeyReadyFor } from './vault'
import { resolveStorage } from './storage/config'
import type { ActionCheckSnapshot, ActionConfigurationStorage, ActionLink } from './storage/contract'

type Actor = { id: string; email: string; version: number }
type Body = Record<string, unknown>
export class ActionError extends Error { constructor(readonly status:number, message:string) { super(message) } }
const fail = (status:number,message:string):never => { throw new ActionError(status,message) }
const json = (body:unknown,status=200) => Response.json(body,{status,headers:{'Cache-Control':'no-store'}})
const allowedKeys = ['name','endpointId','vaultId','secretId','enabled','checkIds','checkSnapshots','version','triggerStatus']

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
function validActionCheckSnapshot(value:unknown, ids:string[]):value is ActionCheckSnapshot {
  if (!value || typeof value!=='object' || Array.isArray(value)) return false
  const item=value as Record<string,unknown>
  return Object.keys(item).every(k=>['id','componentId','configVersion'].includes(k)) &&
    typeof item.id==='string' && ids.includes(item.id) && typeof item.componentId==='string' && item.componentId.length>0 &&
    Number.isSafeInteger(item.configVersion) && Number(item.configVersion)>0
}
async function monitorLinks(storage: ActionConfigurationStorage, componentId: string): Promise<{links:ActionLink[];version:number}> {
  const row = await storage.monitorLinks(componentId)
  if (!row) return fail(404,'Monitor not found')
  if (row.managed) return fail(403,'Gatus-managed monitors are read-only')
  return { links: row.links, version: row.version }
}

async function monitorActionApi(request:Request, storage:ActionConfigurationStorage, actor:Actor, componentId:string):Promise<Response> {
  if (request.method==='GET') return json(await monitorLinks(storage,componentId))
  if (request.method!=='PUT') return fail(404,'Not found')
  const input=await body(request)
  if (Object.keys(input).some(k=>!['links','version'].includes(k)) || !Number.isSafeInteger(input.version) || Number(input.version)<0 || !Array.isArray(input.links) || input.links.length>40) return fail(400,'Invalid action links')
  const links:ActionLink[]=[]
  const seen=new Set<string>()
  for (const value of input.links) {
    if (!value || typeof value!=='object' || Array.isArray(value)) return fail(400,'Invalid action link')
    const item=value as Record<string,unknown>
    if (Object.keys(item).some(k=>!['actionId','onStatus','delayMinutes','cooldownMinutes'].includes(k)) || typeof item.actionId!=='string' || !/^[a-f0-9-]{36}$/.test(item.actionId) || !['up','down'].includes(String(item.onStatus)) || !Number.isSafeInteger(item.delayMinutes) || Number(item.delayMinutes)<0 || Number(item.delayMinutes)>10080 || !Number.isSafeInteger(item.cooldownMinutes) || Number(item.cooldownMinutes)<0 || Number(item.cooldownMinutes)>10080) return fail(400,'Invalid action link')
    const key=`${item.actionId}:${item.onStatus}`
    if (seen.has(key)) return fail(400,'Duplicate action link')
    seen.add(key); links.push(item as ActionLink)
  }
  const current=await monitorLinks(storage,componentId)
  if (current.version!==input.version) return fail(409,'Monitor actions changed. Reload and try again.')
  const order=(values:ActionLink[])=>[...values].sort((a,b)=>`${a.actionId}:${a.onStatus}`.localeCompare(`${b.actionId}:${b.onStatus}`))
  const group=(values:ActionLink[],id:string)=>JSON.stringify(order(values.filter(link=>link.actionId===id)))
  const changedIds=[...new Set([...current.links,...links].map(link=>link.actionId))].filter(id=>group(current.links,id)!==group(links,id))
  if (!await storage.saveMonitorLinks({ componentId, version: Number(input.version), actor, links, changedIds })) return fail(409,'Monitor actions or identity changed. Reload and try again.')
  return json(await monitorLinks(storage,componentId))
}

/** The caller enforces Access, admin role and same-origin mutations. */
export async function actionApi(request:Request, env:ActionEnvironment, actor:Actor, route:string):Promise<Response> {
  const method=request.method, storage=resolveStorage(env)
  if (env.ACTIONS_READY !== 'true' || actionEndpoints(env.ACTION_ENDPOINTS).size===0) return fail(503,'Actions are unavailable')
  const monitorMatch=/^\/admin\/actions\/monitor\/([a-f0-9-]{36})$/.exec(route)
  if (monitorMatch) return monitorActionApi(request,storage.actions,actor,monitorMatch[1]!)
  if (route==='/admin/actions/destinations' && method==='GET') return json([...actionEndpoints(env.ACTION_ENDPOINTS).values()].map(({id,name})=>({id,name})))
  if (route==='/admin/actions/checks' && method==='GET') return json(await storage.actions.checks())
  if (route==='/admin/actions' && method==='GET') return json(await storage.actions.list())
  if (route==='/admin/actions/runs' && method==='GET') return json(await storage.actions.runs())
  const match=/^\/admin\/actions(?:\/([a-f0-9-]{36}))?$/.exec(route)
  if (!match) return fail(404,'Not found')
  const actionId=match[1]
  if (actionId && method==='DELETE') {
    const input=await body(request)
    if (Object.keys(input).some(k=>k!=='version')) return fail(400,'Invalid request')
    const version=checkedVersion(input.version)
    if (!await storage.actions.delete(actionId, version, actor)) return fail(409,'Action changed. Reload and try again.')
    return json({ok:true})
  }
  if ((method!=='POST' && method!=='PATCH') || (method==='POST' && actionId) || (method==='PATCH' && !actionId)) return fail(404,'Not found')
  if (!await vaultKeyReadyFor(storage.vault,env.VAULT_ENCRYPTION_KEY)) return fail(503,'Vault is unavailable')
  const input=await body(request)
  if (Object.keys(input).some(k=>!allowedKeys.includes(k))) return fail(400,'Invalid action')
  if (typeof input.name!=='string' || !input.name.trim() || input.name.length>100 || typeof input.endpointId!=='string' ||
      !Number.isSafeInteger(input.vaultId) || Number(input.vaultId)<1 || !Number.isSafeInteger(input.secretId) || Number(input.secretId)<1 ||
      typeof input.enabled!=='boolean' || !['up','degraded','down','all'].includes(String(input.triggerStatus)) || !Array.isArray(input.checkIds) || input.checkIds.length>20 ||
      input.checkIds.some(x=>typeof x!=='string' || !/^[a-f0-9-]{36}$/.test(x)) || new Set(input.checkIds).size!==input.checkIds.length) return fail(400,'Invalid action')
  const checks=input.checkIds as string[]
  // An older browser may still have an editor open after a deployment. Ask it
  // to refresh rather than accepting check IDs without their identity fence.
  if (input.checkSnapshots===undefined) return fail(409,'Monitor choices are out of date. Refresh the page and try again.')
  if (!Array.isArray(input.checkSnapshots) || input.checkSnapshots.length!==checks.length || !input.checkSnapshots.every(snapshot=>validActionCheckSnapshot(snapshot,checks)) ||
    new Set(input.checkSnapshots.map(snapshot=>(snapshot as ActionCheckSnapshot).id)).size!==checks.length) return fail(400,'Invalid monitor snapshot')
  const endpoint=actionEndpoints(env.ACTION_ENDPOINTS).get(input.endpointId)
  if (!endpoint) return fail(400,'Unknown approved destination')
  if (!await storage.auxiliary.secretExists(Number(input.vaultId), Number(input.secretId), 'value')) return fail(400,'Select an available Secure Value secret')
  const fingerprint=await endpointFingerprint(endpoint), now=Date.now(), id=actionId ?? crypto.randomUUID()
  const version=method==='PATCH' ? checkedVersion(input.version) : 0
  if (method==='POST' && input.version!==undefined) return fail(400,'Invalid action')
  let equivalent=false, unchanged=false
  if (method==='PATCH') {
    const current=await storage.actions.editState(id, version)
    if (!current) return fail(409,'Action changed. Reload and try again.')
    const links=current.checkIds
    equivalent=current.endpoint_id===input.endpointId && current.endpoint_fingerprint===fingerprint && current.vault_id===input.vaultId && current.secret_id===input.secretId && current.enabled===(input.enabled?1:0) && current.trigger_status===input.triggerStatus
      && links.length===checks.length && links.every(link=>checks.includes(link))
    unchanged=equivalent && current.name===input.name.trim()
  }
  const saved = await storage.actions.save({ id, name: String(input.name).trim(), endpointId: String(input.endpointId), fingerprint,
    vaultId: Number(input.vaultId), secretId: Number(input.secretId), enabled: input.enabled === true, triggerStatus: String(input.triggerStatus),
    checks, snapshots: input.checkSnapshots as ActionCheckSnapshot[], actor, now, version, creating: method === 'POST', equivalent, unchanged })
  if (!saved) return fail(409,method==='POST'?'Action limit reached or a selected monitor changed. Reload and try again.':'Action or selected monitor changed. Reload and try again.')
  return json((await storage.actions.list()).find(row=>row.id===id),method==='POST'?201:200)
}
