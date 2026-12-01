import type { Identity, IdentityStorage, User } from './contract'
import { commitD1Mutation } from './d1-mutation'

export async function findOrCreateIdentity(
  db: D1Database,
  identity: Identity,
  newId: string,
): Promise<User> {
  const { issuer, subject, email } = identity
  await db.prepare('INSERT INTO users (id, issuer, subject, email) VALUES (?, ?, ?, ?) ON CONFLICT(issuer, subject) DO UPDATE SET email=excluded.email').bind(newId, issuer, subject, email).run()
  const user = await db.prepare('SELECT * FROM users WHERE issuer=? AND subject=?').bind(issuer, subject).first<User>()
  if (!user) throw new Error('User lookup failed')
  return user
}

export function d1IdentityStorage(db: D1Database): IdentityStorage {
  return {
    findOrCreateIdentity: (identity, newId) => findOrCreateIdentity(db, identity, newId),
    async list() {
      return (await db.prepare('SELECT id, email, role, version FROM users ORDER BY email').all<Pick<User, 'id' | 'email' | 'role' | 'version'>>()).results
    },
    async updateRole(input) {
      const token = crypto.randomUUID()
      const mutation = db.prepare(`UPDATE users SET role=?,version=version+1,mutation_key=?
        WHERE id=? AND version=?
        AND EXISTS (SELECT 1 FROM users actor WHERE actor.id=? AND actor.role='admin' AND actor.version=?)
        AND (?='admin' OR role<>'admin' OR (SELECT COUNT(*) FROM users WHERE role='admin')>1)`)
        .bind(input.role, token, input.id, input.version, input.actor.id, input.actor.version, input.role)
      const audit = db.prepare(`INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
        SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM users WHERE id=? AND mutation_key=?)`)
        .bind(crypto.randomUUID(), input.actor.email, 'update', 'user', input.id, Date.now(), JSON.stringify({ role: input.role }), input.id, token)
      return commitD1Mutation(db, { statements: [mutation, audit], receipt: input.receipt, resultId: input.id, resultVersion: input.version + 1, status: 200,
        guardSql: 'SELECT 1 FROM users WHERE id=? AND mutation_key=?', guardValues: [input.id, token], requireFirstChange: true })
    },
  }
}
