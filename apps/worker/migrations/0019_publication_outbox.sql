CREATE TABLE incident_publication_outbox (
  event_id TEXT PRIMARY KEY NOT NULL,
  incident_id TEXT NOT NULL REFERENCES incidents(id),
  revision INTEGER NOT NULL,
  envelope_version INTEGER NOT NULL CHECK (envelope_version >= 1),
  application_id TEXT NOT NULL,
  wire_body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'admitted', 'quarantined')),
  last_outcome TEXT,
  admitted_at INTEGER,
  UNIQUE (incident_id, revision)
);

CREATE INDEX incident_publication_outbox_due
  ON incident_publication_outbox (application_id, envelope_version, next_attempt_at, event_id)
  WHERE state = 'pending';
