# Deja Worker specification: Monitoring API

Phase 4 review accepted revision `3fdf5981e8a617771423f1fcbbcac811dd89da4d` for progression; later changes require their own review and no product approval is implied. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/worker).

## Existing role and exposure

Gateway `MONITORING_API` handles checks, endpoints, tests and individual history; editor create/edit belongs to operations. It uses shared write-capable `DB` for identity and monitor mutations and private `PROBE` for tests. Access, roles and mutation Origin are enforced.

## Proposed contract and qualification

Replace D1 with scoped monitor projections and typed authority commands after conformance. Tests cannot approve destinations; preserve Gatus ownership. Fail closed on stale configuration or missing readiness and drain in-flight tests before recovery.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.

## Reconciled stage composition

See the [canonical reconciliation](deja-stage-reconciliation.md) for shared dependencies, evidence scope, owners and cleanup. These are proposed gates, not completed tests.

| Stage | Composition and acceptance |
| --- | --- |
| PoC | May exist; monitoring and tests disabled. |
| Prototype | Isolated check, endpoint and diagnostic fixtures. |
| MVP | Individually qualified monitoring and approved destinations. |
| Production | Qualified monitoring; disable and drain tests before rollback. |

Dependencies and retirement: qualify the relevant upstream bindings, authorization and scoped fixtures before enablement; stop and drain work, reconcile uncertain effects, revoke fixture grants and verify scoped readback before retiring temporary resources. Shared resources and approved recovery copies require their own owner and retention decision.
