# Cloudflare application storage

Cloudflare Workers use the `DB` D1 binding. `STATUS_STORAGE_BACKEND` defaults to `d1`; an empty value or another value is rejected. Configure the same selection and database in the operations, monitoring and status APIs, the probe and the CAS helper. The binding must provide D1 prepared statements and batches. The runtime cannot discover the database ID from a binding, so deployment configuration and the endpoint synchronization preflight must identify the same database for every Worker. Keep the existing D1 database when upgrading.

## Records and migrations

The D1 application database owns users and roles, numeric aliases, components, incidents and updates, maintenance, audit events, monitor configuration and observations, endpoint fingerprints, Gatus associations, idempotency receipts, Vault records, notification channels and delivery state, actions and outboxes, dependencies, and transition state. The migrations under `apps/worker/migrations` and their triggers define its schema. Apply pending migrations using the existing D1 deployment procedure and preserve their migration history. Endpoint identities are managed by the reviewed deployment synchronization, not by probes.

The Gatus service owns its source data. R2 holds fallback snapshots and D1 exports, while Worker configuration, Access policy and encryption keys are managed outside D1. The Node deployment uses its separate SQLite schema and migrations under `apps/api`; its database and backups are separate from the Cloudflare application. [Cloudflare D1 backup and recovery](cloudflare-backups.md) describes export coverage, target verification and restore requirements.

## Consistency

D1 batches execute in one transaction. API mutations that update multiple application records use a batch to keep their guarded changes, audit entries and any mutation receipt together. Version checks reject stale writes. Supported idempotency keys bind a request identity and hash to its stored result and permit retries of the same request. The endpoint registry invalidates affected checks when an approved endpoint identity changes.

The scheduled-result transaction checks the saved monitor version, enabled state and endpoint fingerprint before accepting a result. The check, version and scheduled slot identify an observation, so concurrent retries for that slot cannot duplicate it. An older observation can be retained in history but cannot replace a newer current status. When enabled, notification and action transitions are included in the same batch as result acceptance. Probe retention removes observations older than 14 days.

The storage selector exposes typed operations for identities, component and monitor writes, incident and maintenance records, audit reads, aliases, receipts, status reads, scheduled observations, credential resolution, and action and notification delivery jobs. Other Cloudflare application operations still use the D1 binding directly. A future backend must support the same atomicity, optimistic concurrency, retry and result-fencing behavior before it can be selected.
