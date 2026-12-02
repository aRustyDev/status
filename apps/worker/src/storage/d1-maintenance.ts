import type { MaintenanceCreate, MaintenanceUpdate } from './contract'
import { commitD1Mutation } from './d1-mutation'
import { publicationAudit, publicationNotification } from './d1-preview-effects'

function links(db: D1Database, maintenanceId: string, componentIds: string[], token?: string): D1PreparedStatement[] {
  return componentIds.map(componentId => token
    ? db.prepare(`INSERT INTO maintenance_components (maintenance_id, component_id)
        SELECT ?, ? WHERE EXISTS (SELECT 1 FROM maintenance WHERE id=? AND mutation_key=?)
        AND NOT EXISTS (SELECT 1 FROM maintenance_components WHERE maintenance_id=? AND component_id=?)`)
      .bind(maintenanceId, componentId, maintenanceId, token, maintenanceId, componentId)
    : db.prepare('INSERT INTO maintenance_components (maintenance_id, component_id) VALUES (?, ?)').bind(maintenanceId, componentId))
}

export async function createMaintenance(db: D1Database, input: MaintenanceCreate) {
  const statements = [
    db.prepare('INSERT INTO maintenance (id,name,description,starts_at,ends_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .bind(input.id, input.name, input.description, input.startsAt, input.endsAt, input.now, input.now),
    ...links(db, input.id, input.componentIds),
    publicationAudit(db, input.previewScope, input.actorEmail, 'create', 'maintenance', input.id, { startsAt: input.startsAt, endsAt: input.endsAt }),
  ]
  if (input.subscriberNotification) statements.push(publicationNotification(db, input.previewScope, input.id, input.subscriberNotification.eventType,
    input.subscriberNotification.componentIds ?? input.componentIds, input.now))
  return commitD1Mutation(db, { statements, receipt: input.receipt, resultId: input.id, resultVersion: 1, status: 201, guardSql: 'SELECT 1 FROM maintenance WHERE id=?', guardValues: [input.id] })
}

export async function updateMaintenance(db: D1Database, input: MaintenanceUpdate) {
  const token = crypto.randomUUID()
  const statements = [db.prepare('UPDATE maintenance SET name=?,description=?,starts_at=?,ends_at=?,cancelled=?,updated_at=?,version=version+1,mutation_key=? WHERE id=? AND version=?')
    .bind(input.name, input.description, input.startsAt, input.endsAt, input.cancelled, input.now, token, input.id, input.version)]
  if (input.componentIds) {
    statements.push(db.prepare(`DELETE FROM maintenance_components WHERE maintenance_id=?
      AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value=maintenance_components.component_id)
      AND EXISTS (SELECT 1 FROM maintenance WHERE id=? AND mutation_key=?)`)
      .bind(input.id, JSON.stringify(input.componentIds), input.id, token))
    statements.push(...links(db, input.id, input.componentIds, token))
  }
  statements.push(publicationAudit(db, input.previewScope, input.actorEmail, input.event, 'maintenance', input.id,
    { startsAt: input.startsAt, endsAt: input.endsAt }, { table: 'maintenance', id: input.id, token }))
  return commitD1Mutation(db, { statements, receipt: input.receipt, resultId: input.id, resultVersion: input.version + 1, status: 200, guardSql: 'SELECT 1 FROM maintenance WHERE id=? AND mutation_key=?', guardValues: [input.id, token], requireFirstChange: true })
}
