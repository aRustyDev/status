import type { ChannelCheckSnapshot, ChannelConfigurationStorage, ChannelEditState, ChannelItem, ChannelWrite, NotificationResult, VaultActor } from './contract'

type Row = { id:string; name:string; type:'webhook'|'email'; endpointId:string; vaultId:number; secretId:number; recipientId:string | null; enabled:number; version:number; associationVersion:number; createdAt:number; updatedAt:number }
const select = 'id,name,channel_type AS type,endpoint_id AS endpointId,vault_id AS vaultId,secret_id AS secretId,recipient_id AS recipientId,enabled,version,association_version AS associationVersion,created_at AS createdAt,updated_at AS updatedAt'
const statement = (db: D1Database, sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values)

function audit(db:D1Database, actor:VaultActor, action:string, id:string, token:string) {
  return statement(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
    SELECT ?,?,?,?,?,?,CASE WHEN EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?) THEN '{}' ELSE NULL END
    WHERE EXISTS (SELECT 1 FROM notification_channels WHERE id=? AND mutation_key=?)`,crypto.randomUUID(),actor.email,action,'notification_channel',id,Date.now(),actor.id,actor.version,id,token)
}
async function list(db:D1Database):Promise<ChannelItem[]> {
  const rows=(await db.prepare(`SELECT ${select} FROM notification_channels ORDER BY name,id`).all<Row>()).results
  const links=(await db.prepare('SELECT channel_id,check_id FROM notification_channel_checks ORDER BY check_id').all<{channel_id:string;check_id:string}>()).results
  return rows.map(row=>{
    const base = { id:row.id, name:row.name, enabled:row.enabled, version:row.version, associationVersion:row.associationVersion, createdAt:row.createdAt, updatedAt:row.updatedAt, checkIds:links.filter(link=>link.channel_id===row.id).map(link=>link.check_id) }
    return row.type==='email' ? {...base,type:'email',recipientId:row.recipientId} : {...base,type:'webhook',endpointId:row.endpointId,vaultId:row.vaultId,secretId:row.secretId}
  })
}


async function saveChannel(db: D1Database, input: ChannelWrite): Promise<boolean> {
  const { id, actor, checks, type, endpointId, fingerprint, vaultId, secretId, recipientId, emailFingerprint, now, version, expectedAssociation, carryQueued } = input
  const token = crypto.randomUUID()
  const expected=JSON.stringify(input.expectedCheckIds)
  const checkSnapshots=JSON.stringify(input.snapshots)
  const checkSnapshotGuard = `NOT EXISTS (SELECT 1 FROM json_each(?) snapshot WHERE NOT EXISTS (
    SELECT 1 FROM http_checks h WHERE h.id=json_extract(snapshot.value,'$.id') AND h.component_id=json_extract(snapshot.value,'$.componentId')
      AND h.config_version=json_extract(snapshot.value,'$.version') AND NOT EXISTS (SELECT 1 FROM gatus_sources g WHERE g.component_id=h.component_id)))`
  const mutation=input.creating
    ? statement(db,`INSERT INTO notification_channels (id,name,endpoint_id,endpoint_fingerprint,vault_id,secret_id,enabled,mutation_key,created_at,updated_at,channel_type,recipient_id,email_fingerprint)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM notification_channels)<20 AND ${checkSnapshotGuard}`,id,input.name,endpointId,fingerprint,vaultId,secretId,input.enabled?1:0,token,now,now,type,recipientId,emailFingerprint,checkSnapshots)
    : statement(db,`UPDATE notification_channels SET name=?,endpoint_id=?,endpoint_fingerprint=?,vault_id=?,secret_id=?,enabled=?,
      version=version+CASE WHEN name IS ? AND endpoint_id IS ? AND endpoint_fingerprint IS ? AND vault_id IS ? AND secret_id IS ? AND enabled IS ? AND recipient_id IS ? AND email_fingerprint IS ? THEN 0 ELSE 1 END,
      mutation_key=?,updated_at=?,recipient_id=?,email_fingerprint=?
      WHERE id=? AND version=? AND channel_type=? AND association_version=? AND ${checkSnapshotGuard}
      AND NOT EXISTS (SELECT 1 FROM notification_channel_checks WHERE channel_id=notification_channels.id AND check_id NOT IN (SELECT value FROM json_each(?)))
      AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value NOT IN (SELECT check_id FROM notification_channel_checks WHERE channel_id=notification_channels.id))`,input.name,endpointId,fingerprint,vaultId,secretId,input.enabled?1:0,
      input.name,endpointId,fingerprint,vaultId,secretId,input.enabled?1:0,recipientId,emailFingerprint,token,now,recipientId,emailFingerprint,id,version,type,expectedAssociation,checkSnapshots,expected,expected)
  const operations:D1PreparedStatement[]=[mutation]
  if (carryQueued) {
    operations.push(statement(db,`UPDATE notification_outbox SET channel_version=? WHERE channel_id=? AND channel_version=? AND (state IN ('pending','sending') OR (state='failed' AND error_code GLOB 'retry_queued:*')) AND check_id IN (SELECT value FROM json_each(?))
      AND EXISTS (SELECT 1 FROM notification_channels WHERE id=? AND version=? AND mutation_key=?)`,version+1,id,version,JSON.stringify(checks),id,version+1,token))
    operations.push(statement(db,`UPDATE notification_delivery_state SET channel_version=? WHERE channel_id=? AND channel_version=? AND check_id IN (SELECT value FROM json_each(?))
      AND EXISTS (SELECT 1 FROM notification_channels WHERE id=? AND version=? AND mutation_key=?)`,version+1,id,version,JSON.stringify(checks),id,version+1,token))
  }
  operations.push(statement(db,'DELETE FROM notification_channel_checks WHERE channel_id=? AND check_id NOT IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM notification_channels WHERE id=? AND mutation_key=?)',id,JSON.stringify(checks),id,token))
  for (const check of checks) operations.push(statement(db,'INSERT OR IGNORE INTO notification_channel_checks (channel_id,check_id) SELECT ?,? WHERE EXISTS (SELECT 1 FROM notification_channels WHERE id=? AND mutation_key=?)',id,check,id,token))
  operations.push(audit(db,actor,input.creating?'create':'update',id,token))
  const results = await db.batch(operations)
  return !!results[0].meta.changes
}

export function d1ChannelConfigurationStorage(db: D1Database): ChannelConfigurationStorage {
  return {
    list: () => list(db),
    async checks() {
      return (await db.prepare(`SELECT h.id,c.name,h.component_id AS componentId,h.config_version AS version FROM http_checks h JOIN components c ON c.id=h.component_id
        WHERE NOT EXISTS (SELECT 1 FROM gatus_sources g WHERE g.component_id=c.id) ORDER BY c.name,h.id`).all<ChannelCheckSnapshot & { name: string }>()).results
    },
    async deliveries() {
      return (await db.prepare(`SELECT channel_id AS channelId,check_id AS checkId,scheduled_at AS scheduledAt,status,state,attempts,error_code AS errorCode,updated_at AS updatedAt FROM notification_outbox ORDER BY created_at DESC LIMIT 100`).all<Record<string, unknown> & { errorCode: unknown }>()).results
    },
    async exists(id, version) { return !!await statement(db, 'SELECT 1 AS present FROM notification_channels WHERE id=? AND version=?', id, version).first() },
    async auditTest(id, actor) {
      await statement(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
        VALUES (?,?,?,?,?,?,CASE WHEN EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?) THEN '{}' ELSE NULL END)`, crypto.randomUUID(), actor.email, 'test', 'notification_channel', id, Date.now(), actor.id, actor.version).run()
    },
    async recordTest(id, version, result: NotificationResult) {
      const history = await statement(db, `INSERT INTO notification_test_deliveries (id,channel_id,channel_version,result,created_at)
        SELECT ?,id,?,?,? FROM notification_channels WHERE id=?`, crypto.randomUUID(), version, result === 'deferred' ? 'unavailable' : result, Date.now(), id).run()
      return !!history.meta.changes
    },
    async delete(id, version, association, actor) {
      const results = await db.batch([
        statement(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
          SELECT ?,?,?,?,?,?,CASE WHEN EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?) THEN '{}' ELSE NULL END
          WHERE EXISTS (SELECT 1 FROM notification_channels WHERE id=? AND version=? AND association_version=?)`, crypto.randomUUID(), actor.email, 'delete', 'notification_channel', id, Date.now(), actor.id, actor.version, id, version, association),
        statement(db, 'DELETE FROM notification_channels WHERE id=? AND version=? AND association_version=?', id, version, association),
      ])
      return !!results[1].meta.changes
    },
    async checkAvailable(id) {
      return !!await statement(db, `SELECT 1 AS present FROM http_checks h WHERE h.id=? AND NOT EXISTS (SELECT 1 FROM gatus_sources g WHERE g.component_id=h.component_id)`, id).first()
    },
    editState(id, version) {
      return statement(db, `SELECT name,channel_type,endpoint_id,endpoint_fingerprint,vault_id,secret_id,enabled,recipient_id,email_fingerprint
        FROM notification_channels WHERE id=? AND version=?`, id, version).first<ChannelEditState>()
    },
    save: input => saveChannel(db, input),
  }
}
