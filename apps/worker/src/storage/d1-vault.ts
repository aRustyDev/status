import type { EncryptedSecret, SecretMetadata, SealedValue, VaultActor, VaultMetadata, VaultStorage } from './contract'

const secretFields = 'id, vault_id AS vaultId, name, type, created_at AS createdAt, updated_at AS updatedAt, version'
const vaultFields = "id, name, 'local' AS type, created_at AS createdAt, updated_at AS updatedAt"
function statement(db: D1Database, sql: string, ...values: unknown[]) { return db.prepare(sql).bind(...values) }
function audit(db: D1Database, actor: VaultActor, action: string, entity: string, entityId: number) {
  return statement(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details) VALUES (?,?,?,?,?,?,CASE WHEN EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?) THEN '{}' ELSE NULL END)`, crypto.randomUUID(), actor.email, action, entity, String(entityId), Date.now(), actor.id, actor.version)
}

export function d1VaultStorage(db: D1Database): VaultStorage {
  return {
    verifier() { return db.prepare('SELECT nonce,ciphertext FROM vault_key_verifier WHERE id=1').first<SealedValue>() },
    async hasSecrets() { return !!await db.prepare('SELECT 1 AS present FROM vault_secrets LIMIT 1').first() },
    async initializeVerifier(value) { await statement(db, 'INSERT OR IGNORE INTO vault_key_verifier (id,nonce,ciphertext) VALUES (1,?,?)', value.nonce, value.ciphertext).run() },
    encryptedSecret(vaultId, secretId, type) {
      return db.prepare('SELECT type,nonce,ciphertext,version FROM vault_secrets WHERE id=? AND vault_id=? AND type=?').bind(secretId, vaultId, type).first<EncryptedSecret>()
    },
    async monitorConfiguration(checkId, version) {
      const row = await db.prepare('SELECT advanced_config FROM http_checks WHERE id=? AND config_version=?').bind(checkId, version).first<{ advanced_config: string | null }>()
      return row?.advanced_config ?? null
    },
    async integrationReference(kind, id, version) {
      const table = kind === 'channel' ? 'notification_channels' : 'worker_actions'
      const row = await db.prepare(`SELECT vault_id,secret_id FROM ${table} WHERE id=? AND version=?`).bind(id, version).first<{ vault_id: unknown; secret_id: unknown }>()
      return row ? { vaultId: row.vault_id, secretId: row.secret_id } : null
    },
    async listVaults() { return (await db.prepare(`SELECT ${vaultFields} FROM vaults ORDER BY name,id`).all<VaultMetadata>()).results },
    vault(id) { return statement(db, `SELECT ${vaultFields} FROM vaults WHERE id=?`, id).first<VaultMetadata>() },
    async createVault(id, name, now, actor) {
      await db.batch([statement(db, 'INSERT INTO vaults (id,name,created_at,updated_at) VALUES (?,?,?,?)', id, name, now, now), audit(db, actor, 'create', 'vault', id)])
      return statement(db, `SELECT ${vaultFields} FROM vaults WHERE id=?`, id).first<VaultMetadata>()
    },
    async deleteVault(id, actor) {
      const guardedAudit = statement(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
        SELECT ?,?,?,?,?,?,CASE WHEN EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?) THEN '{}' ELSE NULL END
        WHERE EXISTS (SELECT 1 FROM vaults WHERE id=?)`, crypto.randomUUID(), actor.email, 'delete', 'vault', String(id), Date.now(), actor.id, actor.version, id)
      const results = await db.batch([guardedAudit, statement(db, 'DELETE FROM vaults WHERE id=?', id)])
      return !!results[1].meta.changes
    },
    async listSecrets(vaultId) { return (await statement(db, `SELECT ${secretFields} FROM vault_secrets WHERE vault_id=? ORDER BY name,id`, vaultId).all<SecretMetadata>()).results },
    async createSecret(input) {
      await db.batch([statement(db, 'INSERT INTO vault_secrets (id,vault_id,name,type,ciphertext,nonce,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)', input.id, input.vaultId, input.name, input.type, input.sealed.ciphertext, input.sealed.nonce, input.now, input.now), audit(db, input.actor, 'create', 'vault_secret', input.id)])
      return statement(db, `SELECT ${secretFields} FROM vault_secrets WHERE id=?`, input.id).first<SecretMetadata>()
    },
    secretInfo(vaultId, secretId) { return statement(db, 'SELECT type,version FROM vault_secrets WHERE id=? AND vault_id=?', secretId, vaultId).first<{ type: string; version: number }>() },
    async deleteSecret(vaultId, secretId, version, actor) {
      const guardedAudit = statement(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
        SELECT ?,?,?,?,?,?,CASE WHEN EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?) THEN '{}' ELSE NULL END
        WHERE EXISTS (SELECT 1 FROM vault_secrets WHERE id=? AND vault_id=? AND version=?)`, crypto.randomUUID(), actor.email, 'delete', 'vault_secret', String(secretId), Date.now(), actor.id, actor.version, secretId, vaultId, version)
      const results = await db.batch([guardedAudit, statement(db, 'DELETE FROM vault_secrets WHERE id=? AND vault_id=? AND version=?', secretId, vaultId, version)])
      return !!results[1].meta.changes
    },
    async rotateSecret(input) {
      const { vaultId, secretId, version, sealed, now, actor } = input
      const update = statement(db, 'UPDATE vault_secrets SET ciphertext=?,nonce=?,updated_at=?,version=version+1 WHERE id=? AND vault_id=? AND version=?', sealed.ciphertext, sealed.nonce, now, secretId, vaultId, version)
      const guardedAudit = statement(db, `INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
        SELECT ?,?,?,?,?,?,CASE WHEN EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND version=?) THEN '{}' ELSE NULL END
        WHERE EXISTS (SELECT 1 FROM vault_secrets WHERE id=? AND vault_id=? AND version=? AND nonce=?)`, crypto.randomUUID(), actor.email, 'rotate', 'vault_secret', String(secretId), Date.now(), actor.id, actor.version, secretId, vaultId, version + 1, sealed.nonce)
      const results = await db.batch([update, guardedAudit])
      if (!results[0].meta.changes) return { updated: false, record: null }
      return { updated: true, record: await statement(db, `SELECT ${secretFields} FROM vault_secrets WHERE id=?`, secretId).first<SecretMetadata>() }
    },
  }
}
