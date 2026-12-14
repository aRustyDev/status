import type { IncidentCreate, IncidentUpdate } from './contract'
import { publicationEnvelope } from '../publication-relay'
import { commitD1Mutation } from './d1-mutation'

function links(db: D1Database, incidentId: string, componentIds: string[], token?: string): D1PreparedStatement[] {
  return componentIds.map(componentId => token
    ? db.prepare(`INSERT INTO incident_components (incident_id, component_id)
        SELECT ?, ? WHERE EXISTS (SELECT 1 FROM incidents WHERE id=? AND mutation_key=?)
        AND NOT EXISTS (SELECT 1 FROM incident_components WHERE incident_id=? AND component_id=?)`)
      .bind(incidentId, componentId, incidentId, token, incidentId, componentId)
    : db.prepare('INSERT INTO incident_components (incident_id, component_id) VALUES (?, ?)').bind(incidentId, componentId))
}

function publicationOutbox(db: D1Database, applicationId: string, incidentId: string, revision: number, now: number, token?: string) {
  const { eventId, wireBody } = publicationEnvelope(applicationId, incidentId, revision, now)
  return db.prepare(`INSERT INTO incident_publication_outbox
    (event_id, incident_id, revision, envelope_version, application_id, wire_body, created_at, next_attempt_at)
    SELECT ?,?,?,1,?,?,?,? WHERE EXISTS
      (SELECT 1 FROM incidents WHERE id=? AND version=? AND draft=0 AND mutation_key IS ?)`)
    .bind(eventId, incidentId, revision, applicationId, wireBody, now, now, incidentId, revision, token ?? null)
}

export async function createIncident(db: D1Database, input: IncidentCreate) {
  const statements = [
    db.prepare('INSERT INTO incidents (id,title,status,impact,draft,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .bind(input.id, input.title, input.status, input.impact, input.draft ? 1 : 0, input.now, input.now),
    db.prepare('INSERT INTO incident_updates (id,incident_id,body,status,posted_at) VALUES (?,?,?,?,?)')
      .bind(crypto.randomUUID(), input.id, input.body, input.status, input.now),
    ...links(db, input.id, input.componentIds),
    db.prepare('INSERT INTO audit_events (id, actor_email, action, entity_type, entity_id, created_at, details) VALUES (?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), input.actorEmail, 'create', 'incident', input.id, Date.now(), JSON.stringify({ impact: input.impact })),
  ]
  if (!input.draft) statements.push(db.prepare('INSERT INTO audit_events (id, actor_email, action, entity_type, entity_id, created_at, details) VALUES (?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(), input.actorEmail, 'publish', 'incident', input.id, Date.now(), JSON.stringify({ status: input.status, impact: input.impact })))
  if (!input.draft && input.publicationApplicationId) {
    statements.push(publicationOutbox(db, input.publicationApplicationId, input.id, 1, input.now))
  }
  const guardSql = input.includeAlias
    ? "SELECT 1 FROM incidents i JOIN entity_aliases a ON a.entity_id=i.id AND a.entity_type='incident' WHERE i.id=?"
    : 'SELECT 1 FROM incidents WHERE id=?'
  return commitD1Mutation(db, { statements, receipt: input.receipt, resultId: input.id, resultVersion: 1, status: 201, guardSql, guardValues: [input.id], aliasType: input.includeAlias ? 'incident' : undefined })
}

export async function updateIncident(db: D1Database, input: IncidentUpdate) {
  const token = crypto.randomUUID()
  const statements = [db.prepare('UPDATE incidents SET title=?,impact=?,status=?,draft=?,resolved_at=?,updated_at=?,version=version+1,mutation_key=? WHERE id=? AND version=?')
    .bind(input.title, input.impact, input.status, input.draft, input.resolvedAt, input.now, token, input.id, input.version)]
  if (input.updateBody !== undefined) {
    statements.push(db.prepare('INSERT INTO incident_updates (id,incident_id,body,status,posted_at) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM incidents WHERE id=? AND mutation_key=?)')
      .bind(crypto.randomUUID(), input.id, input.updateBody, input.status, input.now, input.id, token))
  }
  if (input.openingBody !== undefined) {
    statements.push(db.prepare(`UPDATE incident_updates SET body=?
      WHERE id=(SELECT id FROM incident_updates WHERE incident_id=? ORDER BY rowid LIMIT 1)
      AND EXISTS (SELECT 1 FROM incidents WHERE id=? AND mutation_key=? AND draft=1)`)
      .bind(input.openingBody, input.id, input.id, token))
  }
  if (input.componentIds) {
    statements.push(db.prepare(`DELETE FROM incident_components WHERE incident_id=?
      AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value=incident_components.component_id)
      AND EXISTS (SELECT 1 FROM incidents WHERE id=? AND mutation_key=?)`)
      .bind(input.id, JSON.stringify(input.componentIds), input.id, token))
    statements.push(...links(db, input.id, input.componentIds, token))
  }
  statements.push(db.prepare(`INSERT INTO audit_events (id,actor_email,action,entity_type,entity_id,created_at,details)
    SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM incidents WHERE id=? AND mutation_key=?)`)
    .bind(crypto.randomUUID(), input.actorEmail, input.event, 'incident', input.id, Date.now(), JSON.stringify({ status: input.status, impact: input.impact }), input.id, token))
  if (input.event === 'publish' && input.publicationApplicationId) {
    statements.push(publicationOutbox(db, input.publicationApplicationId, input.id, input.version + 1, input.now, token))
  }
  return commitD1Mutation(db, { statements, receipt: input.receipt, resultId: input.id, resultVersion: input.version + 1, status: 200, guardSql: 'SELECT 1 FROM incidents WHERE id=? AND mutation_key=?', guardValues: [input.id, token], requireFirstChange: true })
}
