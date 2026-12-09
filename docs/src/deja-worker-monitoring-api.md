# Deja Worker specification: Monitoring API

Phase 4 candidate; independent review pending. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/worker).

## Existing role and exposure

Gateway `MONITORING_API` handles checks, endpoints, tests and individual history; editor create/edit belongs to operations. It uses shared write-capable `DB` for identity and monitor mutations and private `PROBE` for tests. Access, roles and mutation Origin are enforced.

## Proposed contract and qualification

Replace D1 with scoped monitor projections and typed authority commands after conformance. Tests cannot approve destinations; preserve Gatus ownership. Fail closed on stale configuration or missing readiness and drain in-flight tests before recovery.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.
