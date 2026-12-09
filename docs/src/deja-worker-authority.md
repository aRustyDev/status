# Deja Worker specification: Conditional private authority

Phase 4 candidate; independent review pending. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/packages/shared).

## Existing role and exposure

Proposed only: one private runtime D1 mutation principal and compartmentalized typed reads. Operations, status and monitoring identity upserts, monitor/editor commands, probe observations and dispatch claims must migrate. CAS must lose raw D1. Standalone legacy is an alternate physical writer; deployment migrations, endpoint/Gatus synchronization and restore remain separately fenced administrative writers.

## Proposed contract and qualification

Proposed contract stems `identity`, `board-projection`, `monitor-projection`, `credential-current`, `domain-command`, `observation`, `dispatch` and `publication-relay` are not implemented URLs or agreed schemas. Bind caller identity, audience, resource scope, schema version, errors and retries; no generic SQL. Guard mutation, audit, receipt and applicable outbox in one batch. Remove all other runtime raw D1 bindings before claiming confinement. Cut over by family with compatible schema, shadow comparison, drain and fence, receipt checks and compatible rollback.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.
