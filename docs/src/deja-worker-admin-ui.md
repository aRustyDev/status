# Deja Worker specification: Admin UI

Phase 4 candidate; independent review pending. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/admin).

## Existing role and exposure

The gateway calls the private asset Worker via `ADMIN_UI`. Browser commands reach operations; monitoring handles checks, endpoints and tests. APIs enforce roles and Origin. Gatus monitors remain read-only and unsupported upstream controls disabled.

## Proposed contract and qualification

The UI owns no authoritative state. Surface conflict and unavailable capability without leaking provider details. Qualify stale edits, denial, disabled controls and compatibility during rollout and rollback.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.
