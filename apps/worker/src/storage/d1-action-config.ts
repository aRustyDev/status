import type { ActionCheckSnapshot, ActionConfiguration, ActionConfigurationStorage, ActionEditState, ActionLink, ActionWrite, VaultActor } from './contract'

const select = 'id,name,endpoint_id AS endpointId,vault_id AS vaultId,secret_id AS secretId,enabled,trigger_status AS triggerStatus,version,created_at AS createdAt,updated_at AS updatedAt'
const statement = (db: D1Database, sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values)

function audit(db:D1Database, actor:VaultActor, action:string, id:string, token:string) {
  return statement(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
    SELECT ?,?,?,?,?,?,CASE WHEN EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?) THEN '{}' ELSE NULL END
    WHERE EXISTS (SELECT 1 FROM worker_actions WHERE id=? AND mutation_key=?)`,crypto.randomUUID(),actor.email,action,'action',id,Date.now(),actor.id,actor.version,id,token)
}
async function list(db:D1Database):Promise<ActionConfiguration[]> {
  const rows=(await db.prepare(`SELECT ${select} FROM worker_actions ORDER BY name,id`).all<Omit<ActionConfiguration, 'checkIds'>>()).results
  const links=(await db.prepare(`SELECT action_id,check_id FROM worker_action_checks UNION SELECT l.action_id,h.id AS check_id FROM monitor_action_links l JOIN http_checks h ON h.component_id=l.component_id ORDER BY check_id`).all<{action_id:string;check_id:string}>()).results
  return rows.map(row=>({...row,checkIds:links.filter(link=>link.action_id===row.id).map(link=>link.check_id)}))
}

async function monitorLinks(db:D1Database, componentId:string):Promise<{managed:boolean;links:ActionLink[];version:number} | null> {
  // One SQL statement observes the links and revision in the same D1 snapshot.
  const row=await statement(db, `WITH links AS (
    SELECT action_id AS actionId,on_status AS onStatus,delay_minutes AS delayMinutes,cooldown_minutes AS cooldownMinutes FROM monitor_action_links WHERE component_id=? AND on_status IN ('up','down')
    UNION SELECT a.id, status.value, 0, 0 FROM worker_action_checks ac JOIN http_checks h ON h.id=ac.check_id JOIN worker_actions a ON a.id=ac.action_id
    JOIN json_each('["up","down"]') status ON (a.trigger_status=status.value OR a.trigger_status='all')
    WHERE h.component_id=? AND NOT EXISTS (SELECT 1 FROM monitor_action_links l WHERE l.component_id=h.component_id AND l.action_id=a.id)
    ORDER BY actionId,onStatus)
    SELECT EXISTS (SELECT 1 FROM gatus_sources WHERE component_id=c.id) AS managed,
      COALESCE((SELECT version FROM monitor_action_revisions WHERE component_id=c.id),0) AS version,
      (SELECT json_group_array(json_object('actionId',actionId,'onStatus',onStatus,'delayMinutes',delayMinutes,'cooldownMinutes',cooldownMinutes)) FROM links) AS links
    FROM components c WHERE c.id=?`,componentId,componentId,componentId).first<{managed:number;version:number;links:string}>()
  if (!row) return null
  return { managed: Boolean(row.managed), links: JSON.parse(row.links) as ActionLink[], version: row.version }
}


async function saveMonitorLinks(db: D1Database, input: { componentId: string; version: number; actor: VaultActor; links: ActionLink[]; changedIds: string[] }): Promise<boolean> {
  const { componentId, version, actor, links, changedIds } = input
  if (changedIds.length===0) {
    const results=await db.batch([
      statement(db,'INSERT OR IGNORE INTO monitor_action_revisions (component_id) SELECT id FROM components WHERE id=?',componentId),
      statement(db, `UPDATE monitor_action_revisions SET version=version WHERE component_id=? AND version=? AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?) AND NOT EXISTS (SELECT 1 FROM gatus_sources WHERE component_id=?)`,componentId,version,actor.id,actor.version,componentId),
    ])
    if (!results[1].meta.changes) return false
    return true
  }
  const changed=JSON.stringify(changedIds)
  const token=crypto.randomUUID(), selected=JSON.stringify(links)
  const guard=`EXISTS (SELECT 1 FROM monitor_action_revisions WHERE component_id=? AND mutation_key=?)`
  const operations=[
    statement(db, 'INSERT OR IGNORE INTO monitor_action_revisions (component_id) SELECT id FROM components WHERE id=?',componentId),
    statement(db, `UPDATE monitor_action_revisions SET version=version+1,mutation_key=? WHERE component_id=? AND version=?
      AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?)
      AND NOT EXISTS (SELECT 1 FROM gatus_sources WHERE component_id=?)
      AND NOT EXISTS (SELECT 1 FROM json_each(?) item WHERE NOT EXISTS (SELECT 1 FROM worker_actions a WHERE a.id=json_extract(item.value,'$.actionId')))`, token,componentId,version,actor.id,actor.version,componentId,selected),
    // Fence action editors opened before this monitor changed. Carry unaffected
    // jobs to the new action version without resetting claims.
    statement(db, `UPDATE worker_actions SET version=version+1 WHERE id IN (SELECT value FROM json_each(?)) AND ${guard}`,changed,componentId,token),
    statement(db, `UPDATE worker_action_outbox AS o SET action_version=action_version+1 WHERE action_id IN (SELECT value FROM json_each(?)) AND state IN ('pending','executing') AND EXISTS (SELECT 1 FROM worker_actions a WHERE a.id=o.action_id AND a.version=o.action_version+1) AND ${guard}
      AND (NOT EXISTS (SELECT 1 FROM http_checks h WHERE h.id=o.check_id AND h.component_id=?) OR EXISTS (SELECT 1 FROM monitor_action_links l JOIN json_each(?) j ON json_extract(j.value,'$.actionId')=l.action_id AND json_extract(j.value,'$.onStatus')=l.on_status AND json_extract(j.value,'$.delayMinutes')=l.delay_minutes AND json_extract(j.value,'$.cooldownMinutes')=l.cooldown_minutes WHERE l.id=o.link_id))`,changed,componentId,token,componentId,selected),
    // Preserve a legacy degraded trigger when the action remains linked. The monitor editor only exposes down and recovery.
    statement(db, `INSERT OR IGNORE INTO monitor_action_links (id,component_id,action_id,on_status,delay_minutes,cooldown_minutes)
      SELECT lower(hex(randomblob(16))),?,a.id,'degraded',0,0 FROM worker_action_checks ac JOIN http_checks h ON h.id=ac.check_id JOIN worker_actions a ON a.id=ac.action_id
      WHERE h.component_id=? AND a.trigger_status IN ('degraded','all') AND EXISTS (SELECT 1 FROM json_each(?) j WHERE json_extract(j.value,'$.actionId')=a.id) AND ${guard}`,componentId,componentId,selected,componentId,token),
    statement(db, `DELETE FROM worker_action_checks WHERE check_id IN (SELECT id FROM http_checks WHERE component_id=?) AND NOT EXISTS (SELECT 1 FROM worker_actions a WHERE a.id=worker_action_checks.action_id AND a.trigger_status='degraded' AND NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE json_extract(j.value,'$.actionId')=a.id)) AND ${guard}`,componentId,selected,componentId,token),
    statement(db, `DELETE FROM monitor_action_links WHERE component_id=? AND ((on_status='degraded' AND action_id NOT IN (SELECT json_extract(value,'$.actionId') FROM json_each(?))) OR (on_status<>'degraded' AND NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE json_extract(j.value,'$.actionId')=monitor_action_links.action_id AND json_extract(j.value,'$.onStatus')=monitor_action_links.on_status AND json_extract(j.value,'$.delayMinutes')=monitor_action_links.delay_minutes AND json_extract(j.value,'$.cooldownMinutes')=monitor_action_links.cooldown_minutes))) AND ${guard}`,componentId,selected,selected,componentId,token),
  ]
  for (const link of links) operations.push(statement(db, `INSERT OR IGNORE INTO monitor_action_links (id,component_id,action_id,on_status,delay_minutes,cooldown_minutes) SELECT ?,?,?,?,?,? WHERE ${guard}`,crypto.randomUUID(),componentId,link.actionId,link.onStatus,link.delayMinutes,link.cooldownMinutes,componentId,token))
  // Legacy jobs with unchanged zero-delay policies can follow the newly
  // materialized link without losing their claim or execution fence.
  operations.push(statement(db, `UPDATE worker_action_outbox AS o SET link_id=(SELECT l.id FROM monitor_action_links l JOIN http_checks h ON h.component_id=l.component_id WHERE h.id=o.check_id AND l.action_id=o.action_id AND l.on_status=o.status AND l.delay_minutes=0 AND l.cooldown_minutes=0),
    action_version=(SELECT a.version FROM worker_actions a WHERE a.id=o.action_id)
    WHERE o.link_id IS NULL AND o.state IN ('pending','executing') AND o.check_id IN (SELECT id FROM http_checks WHERE component_id=?) AND ${guard}
      AND EXISTS (SELECT 1 FROM worker_actions a WHERE a.id=o.action_id AND (a.version=o.action_version OR (a.version=o.action_version+1 AND a.id IN (SELECT value FROM json_each(?)))))
      AND EXISTS (SELECT 1 FROM monitor_action_links l JOIN http_checks h ON h.component_id=l.component_id WHERE h.id=o.check_id AND l.action_id=o.action_id AND l.on_status=o.status AND l.delay_minutes=0 AND l.cooldown_minutes=0)`,componentId,componentId,token,changed))
  operations.push(statement(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details) SELECT ?,?,'update','monitor-actions',?,?, '{}' WHERE ${guard}`,crypto.randomUUID(),actor.email,componentId,Date.now(),componentId,token))
  const results=await db.batch(operations)
  if (!results[1].meta.changes) return false
  return true
}

async function saveAction(db: D1Database, input: ActionWrite): Promise<boolean> {
  const { id, now, version, actor, checks, equivalent, unchanged, fingerprint } = input
  const token = crypto.randomUUID()
  // Fence the editor's monitor identity and configuration in the same transaction as the action mutation.
  const unchangedChecks=`NOT EXISTS (SELECT 1 FROM json_each(?) selected WHERE NOT EXISTS (
    SELECT 1 FROM http_checks h WHERE h.id=json_extract(selected.value,'$.id') AND h.component_id=json_extract(selected.value,'$.componentId')
      AND h.config_version=json_extract(selected.value,'$.configVersion') AND NOT EXISTS (SELECT 1 FROM gatus_sources g WHERE g.component_id=h.component_id)))`
  const snapshots=JSON.stringify(input.snapshots)
  const mutation=input.creating
    ? statement(db,`INSERT INTO worker_actions (id,name,endpoint_id,endpoint_fingerprint,vault_id,secret_id,enabled,trigger_status,mutation_key,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM worker_actions)<20 AND ${unchangedChecks}`,id,input.name,input.endpointId,fingerprint,input.vaultId,input.secretId,input.enabled?1:0,input.triggerStatus,token,now,now,snapshots)
    : statement(db,`UPDATE worker_actions SET name=?,endpoint_id=?,endpoint_fingerprint=?,vault_id=?,secret_id=?,enabled=?,trigger_status=?,version=version+?,mutation_key=?,updated_at=? WHERE id=? AND version=? AND ${unchangedChecks}`,input.name,input.endpointId,fingerprint,input.vaultId,input.secretId,input.enabled?1:0,input.triggerStatus,unchanged?0:1,token,now,id,version,snapshots)
  const operations:D1PreparedStatement[]=[mutation,
    statement(db, `INSERT OR IGNORE INTO monitor_action_revisions (component_id) SELECT h.component_id FROM http_checks h WHERE h.id IN (SELECT check_id FROM worker_action_checks WHERE action_id=?) OR h.id IN (SELECT value FROM json_each(?)) OR h.component_id IN (SELECT component_id FROM monitor_action_links WHERE action_id=?)`,id,JSON.stringify(checks),id),
    statement(db, `UPDATE monitor_action_revisions SET version=version+1 WHERE component_id IN (SELECT h.component_id FROM http_checks h WHERE h.id IN (SELECT check_id FROM worker_action_checks WHERE action_id=?) OR h.id IN (SELECT value FROM json_each(?)) OR h.component_id IN (SELECT component_id FROM monitor_action_links WHERE action_id=?)) AND EXISTS (SELECT 1 FROM worker_actions WHERE id=? AND mutation_key=?)`,id,JSON.stringify(checks),id,id,token),
    statement(db, `DELETE FROM monitor_action_links WHERE action_id=? AND component_id IN (SELECT component_id FROM http_checks) AND component_id NOT IN (SELECT component_id FROM http_checks WHERE id IN (SELECT value FROM json_each(?))) AND EXISTS (SELECT 1 FROM worker_actions WHERE id=? AND mutation_key=?)`,id,JSON.stringify(checks),id,token),
    statement(db,'DELETE FROM worker_action_checks WHERE action_id=? AND check_id NOT IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM worker_actions WHERE id=? AND mutation_key=?)',id,JSON.stringify(checks),id,token)]
  for (const check of checks) operations.push(statement(db,'INSERT OR IGNORE INTO worker_action_checks (action_id,check_id) SELECT ?,? WHERE EXISTS (SELECT 1 FROM worker_actions WHERE id=? AND mutation_key=?)',id,check,id,token))
  if (!input.creating && equivalent && !unchanged) {
    // Carry pending and claimed work without resetting a claim or retrying an
    // action that may already have reached its destination.
    operations.push(statement(db,`UPDATE worker_action_outbox SET action_version=? WHERE action_id=? AND action_version=? AND state IN ('pending','executing') AND EXISTS (SELECT 1 FROM worker_actions WHERE id=? AND mutation_key=?)`,version+1,id,version,id,token))
  }
  operations.push(audit(db,actor,input.creating?'create':'update',id,token))
  const results=await db.batch(operations)
  return !!results[0].meta.changes
}

export function d1ActionConfigurationStorage(db: D1Database): ActionConfigurationStorage {
  return {
    list: () => list(db),
    async checks() {
      return (await db.prepare(`SELECT h.id,c.name,h.component_id AS componentId,h.config_version AS configVersion FROM http_checks h JOIN components c ON c.id=h.component_id
        WHERE NOT EXISTS (SELECT 1 FROM gatus_sources g WHERE g.component_id=c.id) ORDER BY c.name,h.id`).all<ActionCheckSnapshot & { name: string }>()).results
    },
    async runs() {
      return (await db.prepare(`SELECT action_id AS actionId,check_id AS checkId,scheduled_at AS scheduledAt,status,state,updated_at AS updatedAt FROM worker_action_outbox ORDER BY created_at DESC LIMIT 100`).all<Record<string, unknown>>()).results
    },
    monitorLinks: componentId => monitorLinks(db, componentId),
    saveMonitorLinks: input => saveMonitorLinks(db, input),
    async delete(id, version, actor) {
      const results = await db.batch([
        statement(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
          SELECT ?,?,?,?,?,?,CASE WHEN EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?) THEN '{}' ELSE NULL END
          WHERE EXISTS (SELECT 1 FROM worker_actions WHERE id=? AND version=?)`, crypto.randomUUID(), actor.email, 'delete', 'action', id, Date.now(), actor.id, actor.version, id, version),
        statement(db, 'DELETE FROM worker_actions WHERE id=? AND version=?', id, version),
      ])
      return !!results[1].meta.changes
    },
    async editState(id, version) {
      const current = await statement(db, 'SELECT name,endpoint_id,endpoint_fingerprint,vault_id,secret_id,enabled,trigger_status FROM worker_actions WHERE id=? AND version=?', id, version)
        .first<Omit<ActionEditState, 'checkIds'>>()
      if (!current) return null
      const links = (await statement(db, 'SELECT check_id FROM worker_action_checks WHERE action_id=? UNION SELECT h.id AS check_id FROM monitor_action_links l JOIN http_checks h ON h.component_id=l.component_id WHERE l.action_id=?', id, id).all<{ check_id: string }>()).results
      return { ...current, checkIds: links.map(link => link.check_id) }
    },
    save: input => saveAction(db, input),
  }
}
