import { endpointFingerprint, parseEndpoints, type Endpoint } from './endpoint-config'
import { resolveStorage } from './storage/config'
import type { ActionJob, ActionResult, ApplicationStorage } from './storage/contract'

export { enqueueActionTransition } from './storage/d1-action-jobs'

/** Private in-process execution, authorized by the saved action and check version. */
export type ActionEnvironment = {DB:D1Database;ACTION_ENDPOINTS?:string;ACTIONS_READY?:string;VAULT_ENCRYPTION_KEY?:string;[key:string]:unknown}
export function actionEndpoints(value:string|undefined):Map<string,Endpoint> {
  try { return new Map([...parseEndpoints(value??'[]')].filter(([,endpoint])=>new URL(endpoint.url).protocol==='https:')) } catch {return new Map()}
}

async function executeAction(env:ActionEnvironment,job:ActionJob,claimedAt:number,storage:ApplicationStorage):Promise<ActionResult> {
  try {
    if(env.ACTIONS_READY!=='true') return 'unavailable'
    const action=await storage.actionJobs.action(job.action_id,job.action_version)
    if(!action) return 'unavailable'
    const endpoint=actionEndpoints(env.ACTION_ENDPOINTS).get(action.endpoint_id)
    if(!endpoint||await endpointFingerprint(endpoint)!==action.endpoint_fingerprint) return 'unavailable'
    const ready=()=>storage.actionJobs.ready(job.id,Date.now())
    if(!await ready()) return 'deferred'
    const active=()=>storage.actionJobs.active(job)
    if(!await active()) return await ready() ? 'unavailable' : 'deferred'
    const credential=await storage.credentials.action(env.VAULT_ENCRYPTION_KEY,action.id,action.version)
    if(!credential||credential.value.length>4096||!/^[A-Za-z0-9._~+/-]+=*$/.test(credential.value)) return await ready() ? 'unavailable' : 'deferred'
    if(!await active()) return await ready() ? 'unavailable' : 'deferred'
    // Deferral is safe here: no network call has been made for this claim.
    const checkedAt=Date.now()
    const claim=await storage.actionJobs.verifyClaim(job,claimedAt,credential,checkedAt)
    // A D1 lookup can itself cross the claim or job deadline. Reserve the
    // complete transport timeout before another worker marks this uncertain.
    const readyAt=Date.now()
    if(!claim || readyAt+5_000>=claimedAt+30_000 || (!claim.maintenanceExempt && readyAt-claim.createdAt>=3_600_000) || (claim.nextMaintenance!==null && claim.nextMaintenance<=readyAt)) return 'deferred'
    const init:RequestInit={method:'POST',redirect:'manual',signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/json',Authorization:`Bearer ${credential.value}`,'Idempotency-Key':job.id},body:JSON.stringify({event:'monitor_status',checkId:job.check_id,status:job.status,scheduledAt:job.scheduled_at})}
    let response:Response
    if(endpoint.binding) {
      const binding=env[endpoint.binding]
      if(!binding||typeof binding!=='object'||!('fetch' in binding)||typeof binding.fetch!=='function') return 'unavailable'
      response=await binding.fetch(endpoint.url,init) as Response
    } else response=await fetch(endpoint.url,init)
    const ok=response.status>=200&&response.status<300
    void response.body?.cancel().catch(() => {})
    return ok?'completed':'uncertain'
  } catch {return 'uncertain'}
}

/** Claim before any external call and never retry a claimed action, including after crashes. */
export async function flushActions(env:ActionEnvironment):Promise<void> {
  if(env.ACTIONS_READY!=='true'||!env.ACTION_ENDPOINTS) return
  const storage = resolveStorage(env)
  let jobs:ActionJob[]
  try { jobs = await storage.actionJobs.due(Date.now()) } catch { return }
  for (const job of jobs) {
    const claimedAt = Date.now()
    if (!await storage.actionJobs.claim(job, claimedAt)) continue
    let result = await executeAction(env, job, claimedAt, storage)
    // A cosmetic rename can carry a pre-send claim to the new version.
    if (result === 'unavailable' && await storage.actionJobs.renamed(job, claimedAt)) result = 'deferred'
    await storage.actionJobs.finish(job, claimedAt, result, Date.now())
  }
}
