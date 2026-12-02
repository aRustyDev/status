import type { Receipt } from '../idempotency'
import { commitD1Mutation } from './d1-mutation'
import type { ComponentMutation, ComponentStorage } from './contract'

async function writeComponent(db: D1Database, input: ComponentMutation, version?: number): Promise<Receipt | null> {
  const token = crypto.randomUUID()
  const auditId = crypto.randomUUID()
  const values = JSON.stringify(version === undefined ? { status: input.status } : { status: input.status, position: input.position })
  const mutation = version === undefined
    ? db.prepare('INSERT INTO components (id,name,position,manual_status,updated_at) VALUES (?,?,?,?,?)')
      .bind(input.id, input.name, input.position, input.status, input.now)
    : db.prepare('UPDATE components SET name=?, manual_status=?, position=?, updated_at=?, version=version+1, mutation_key=? WHERE id=? AND version=?')
      .bind(input.name, input.status, input.position, input.now, token, input.id, version)
  const audit = version === undefined
    ? db.prepare('INSERT INTO audit_events (id, actor_email, action, entity_type, entity_id, created_at, details) VALUES (?,?,?,?,?,?,?)')
      .bind(auditId, input.actorEmail, 'create', 'component', input.id, Date.now(), values)
    : db.prepare('INSERT INTO audit_events (id, actor_email, action, entity_type, entity_id, created_at, details) SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM components WHERE id=? AND mutation_key=?)')
      .bind(auditId, input.actorEmail, 'update', 'component', input.id, Date.now(), values, input.id, token)
  const guardSql = version === undefined ? 'SELECT 1 FROM components WHERE id=?' : 'SELECT 1 FROM components WHERE id=? AND mutation_key=?'
  const guardValues = version === undefined ? [input.id] : [input.id, token]
  return commitD1Mutation(db, {
    statements: [mutation, audit], receipt: input.receipt, resultId: input.id,
    resultVersion: version === undefined ? 1 : version + 1,
    status: version === undefined ? 201 : 200, guardSql, guardValues,
    requireFirstChange: version !== undefined,
  })
}

export function d1ComponentStorage(db: D1Database): ComponentStorage {
  return {
    async get(id) {
      return db.prepare('SELECT name, manual_status AS status, position FROM components WHERE id=?').bind(id).first<{ name: string; status: string; position: number }>()
    },
    create: input => writeComponent(db, input),
    update: input => writeComponent(db, input, input.version),
  }
}
