# Deja Worker specification: Gateway

Phase 4 review accepted revision `3fdf5981e8a617771423f1fcbbcac811dd89da4d` for progression; later changes require their own review and no product approval is implied. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/gateway).

## Existing role and exposure

The public Access-protected gateway uses `API`, `STATUS_UI`, `ADMIN_UI`, `STATUS_API`, `MONITORING_API` and `PREVIEW_DISPATCHER` service bindings. Editor create/edit routes to operations; checks, endpoints, tests and monitor history route to monitoring. Asset authorization calls operations `/api/v1/auth/me` and may upsert identity. Preview verification is identity-only and non-writing. Preview headers bypass fallback. Browser mutations enforce Origin and API roles.

## Proposed contract and qualification

A proposed machine route requires its own scoped authentication, audience and resource authorization. Fail closed on Access or authorization failure. Retain compatible UI assets during rollback; qualify route precedence and preview isolation.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.

## Reconciled stage composition

See the [canonical reconciliation](deja-stage-reconciliation.md) for shared dependencies, evidence scope, owners and cleanup. These are proposed gates, not completed tests.

| Stage | Composition and acceptance |
| --- | --- |
| PoC | Protected route, Access, Origin and identity checks. |
| Prototype | Isolated routing, role and preview tests. |
| MVP | Hosted roles, session expiry and compatible assets. |
| Production | Qualified routes and Access; drain routes before compatible rollback. |

Dependencies and retirement: qualify the relevant upstream bindings, authorization and scoped fixtures before enablement; stop and drain work, reconcile uncertain effects, revoke fixture grants and verify scoped readback before retiring temporary resources. Shared resources and approved recovery copies require their own owner and retention decision.
