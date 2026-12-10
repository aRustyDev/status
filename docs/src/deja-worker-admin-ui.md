# Deja Worker specification: Admin UI

Phase 4 review accepted revision `3fdf5981e8a617771423f1fcbbcac811dd89da4d` for progression; later changes require their own review and no product approval is implied. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/admin).

## Existing role and exposure

The gateway calls the private asset Worker via `ADMIN_UI`. Browser commands reach operations; monitoring handles checks, endpoints and tests. APIs enforce roles and Origin. Gatus monitors remain read-only and unsupported upstream controls disabled.

## Proposed contract and qualification

The UI owns no authoritative state. Surface conflict and unavailable capability without leaking provider details. Qualify stale edits, denial, disabled controls and compatibility during rollout and rollback.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.

## Reconciled stage composition

See the [canonical reconciliation](deja-stage-reconciliation.md) for shared dependencies, evidence scope, owners and cleanup. These are proposed gates, not completed tests.

| Stage | Composition and acceptance |
| --- | --- |
| PoC | Operator draft and publish; viewer denied. |
| Prototype | Native/BSP edits, maintenance and role/Origin tests. |
| MVP | Hosted session expiry, draft recovery and one commit. |
| Production | Qualified assets; retire old bundle only after rollback horizon. |

Dependencies and retirement: qualify the relevant upstream bindings, authorization and scoped fixtures before enablement; stop and drain work, reconcile uncertain effects, revoke fixture grants and verify scoped readback before retiring temporary resources. Shared resources and approved recovery copies require their own owner and retention decision.
