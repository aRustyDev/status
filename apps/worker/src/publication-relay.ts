import { boundedBody } from './idempotency'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const token = /^[A-Za-z0-9_-]{43}$/
const retryDelayMs = 30_000

export interface PublicationRelayEnv {
  DEPLOYMENT_ENVIRONMENT?: string
  LOCAL_PUBLICATION_OUTBOX_ONLY?: string
  LOCAL_AETHERSPRITE_APPLICATION_ID?: string
  LOCAL_AETHERSPRITE_TOKEN?: string
  LOCAL_AETHERSPRITE?: Fetcher
}

// This reserved fixture application is outside the relay's UUID namespace.
// Even a later process with a real local transport cannot drain these rows.
export function publicationApplicationId(env: PublicationRelayEnv) {
  if (env.DEPLOYMENT_ENVIRONMENT === 'local' && env.LOCAL_PUBLICATION_OUTBOX_ONLY === 'true') return 'local-disabled'
  return localPublicationRelay(env)?.applicationId
}

export function localPublicationRelay(env: PublicationRelayEnv) {
  if (env.LOCAL_PUBLICATION_OUTBOX_ONLY === 'true') return undefined
  if (env.DEPLOYMENT_ENVIRONMENT !== 'local' || !env.LOCAL_AETHERSPRITE ||
      !env.LOCAL_AETHERSPRITE_APPLICATION_ID || !uuid.test(env.LOCAL_AETHERSPRITE_APPLICATION_ID) ||
      !env.LOCAL_AETHERSPRITE_TOKEN || !token.test(env.LOCAL_AETHERSPRITE_TOKEN)) return undefined
  return {
    applicationId: env.LOCAL_AETHERSPRITE_APPLICATION_ID,
    producerToken: env.LOCAL_AETHERSPRITE_TOKEN,
    transport: env.LOCAL_AETHERSPRITE,
  }
}

export function publicationEnvelope(applicationId: string, incidentId: string, revision: number, now: number) {
  const eventId = crypto.randomUUID()
  const wireBody = JSON.stringify({
    event_id: eventId,
    application_id: applicationId,
    event_type: 'status.page.published',
    occurred_at: new Date(now).toISOString(),
    payload_content_type: 'application/json',
    payload: JSON.stringify({ schema_version: 1, incident_id: incidentId, revision }),
    labels: { source: 'deja' },
  })
  return { eventId, wireBody }
}

type Relay = NonNullable<ReturnType<typeof localPublicationRelay>>
type PendingPublication = { event_id: string; wire_body: string; attempt_count: number }
type Admission = {
  state: 'pending' | 'admitted' | 'quarantined'
  outcome: 'accepted' | 'already_ingested' | 'rejected' | 'event_conflict' | 'unconfirmed'
}

async function submit(relay: Relay, row: PendingPublication): Promise<Admission> {
  const unconfirmed: Admission = { state: 'pending', outcome: 'unconfirmed' }
  try {
    const response = await relay.transport.fetch('https://aethersprite.internal/api/v1/event', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + relay.producerToken },
      body: row.wire_body,
      signal: AbortSignal.timeout(4_000),
    })
    if (response.status === 201 || response.status === 409) {
      const reply = JSON.parse(await boundedBody(response, false, 4_000))
      if (response.status === 201 && reply.event_id === row.event_id &&
          reply.application_id === relay.applicationId && typeof reply.received_at === 'string' &&
          Number.isFinite(Date.parse(reply.received_at))) {
        return { state: 'admitted', outcome: 'accepted' }
      }
      // The pinned producer emits this only after checking its committed scope and fingerprint.
      if (response.status === 409 && reply.id === 'EventAlreadyIngested') {
        return { state: 'admitted', outcome: 'already_ingested' }
      }
      if (response.status === 409 && ['EventBodyConflict', 'EventIdUnavailable'].includes(reply.id)) {
        return { state: 'quarantined', outcome: 'event_conflict' }
      }
      return unconfirmed
    }
    await response.body?.cancel()
    if ([400, 401, 403, 404, 413, 415].includes(response.status)) {
      return { state: 'quarantined', outcome: 'rejected' }
    }
  } catch {
    // A response can be lost after commit. Retry the persisted bytes with the original event ID.
  }
  return unconfirmed
}

export async function relayPublications(db: D1Database, relay: Relay): Promise<void> {
  const due = await db.prepare(`SELECT event_id, wire_body, attempt_count FROM incident_publication_outbox
    WHERE state='pending' AND application_id=? AND envelope_version=1 AND next_attempt_at<=?
    ORDER BY next_attempt_at, event_id LIMIT 4`).bind(relay.applicationId, Date.now()).all<PendingPublication>()
  for (const row of due.results) {
    const { state, outcome } = await submit(relay, row)
    const now = Date.now()
    // Concurrent scans can submit the same immutable event. Only one advances this D1 row.
    await db.prepare(`UPDATE incident_publication_outbox
      SET state=?, last_outcome=?, next_attempt_at=?, attempt_count=attempt_count+1, admitted_at=?
      WHERE event_id=? AND state='pending' AND attempt_count=?`)
      .bind(state, outcome, now + retryDelayMs, state === 'admitted' ? now : null, row.event_id, row.attempt_count).run()
  }
}
