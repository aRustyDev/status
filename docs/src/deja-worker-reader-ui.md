# Deja Worker specification: Reader UI

Phase 4 review accepted revision `3fdf5981e8a617771423f1fcbbcac811dd89da4d` for progression; later changes require their own review and no product approval is implied. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/status).

## Existing role and exposure

The gateway calls the private asset Worker via `STATUS_UI`; the browser requests committed board data through the status API. The Worker owns assets, not domain data.

## Proposed contract and qualification

The proposed scoped board projection excludes drafts and secrets. Use a primary read or propagated D1 session bookmark after publication. Surface dependency errors and preserve compatible assets for rollback; test draft exclusion and stale reads.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.

## Reconciled stage composition

See the [canonical reconciliation](deja-stage-reconciliation.md) for shared dependencies, evidence scope, owners and cleanup. These are proposed gates, not completed tests.

| Stage | Composition and acceptance |
| --- | --- |
| PoC | Protected synthetic published board and draft exclusion. |
| Prototype | List, paging, detail and poll fixtures. |
| MVP | Hosted privacy, role and old/new asset tests. |
| Production | Qualified assets; retain old bundle through rollback horizon. |

Dependencies and retirement: qualify the relevant upstream bindings, authorization and scoped fixtures before enablement; stop and drain work, reconcile uncertain effects, revoke fixture grants and verify scoped readback before retiring temporary resources. Shared resources and approved recovery copies require their own owner and retention decision.
