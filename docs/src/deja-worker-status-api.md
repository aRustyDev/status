# Deja Worker specification: Status API

Phase 4 review accepted revision `3fdf5981e8a617771423f1fcbbcac811dd89da4d` for progression; later changes require their own review and no product approval is implied. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/worker).

## Existing role and exposure

Gateway `STATUS_API` serves reader data and can upsert human identities in shared `DB`: it is physically a D1 writer.

## Proposed contract and qualification

Move identity upserts to authority commands and use a confined public-board projection without raw `DB`. Fail closed on authorization/dependency failure and test causal read-after-write, draft exclusion and binding removal.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.

## Reconciled stage composition

See the [canonical reconciliation](deja-stage-reconciliation.md) for shared dependencies, evidence scope, owners and cleanup. These are proposed gates, not completed tests.

| Stage | Composition and acceptance |
| --- | --- |
| PoC | Published projection with primary or causal reads. |
| Prototype | Paging, detail, polling and alias fixtures. |
| MVP | Hosted compatible reads and role denial. |
| Production | Qualified projections; replace raw D1 binding only after authority cutover. |

Dependencies and retirement: qualify the relevant upstream bindings, authorization and scoped fixtures before enablement; stop and drain work, reconcile uncertain effects, revoke fixture grants and verify scoped readback before retiring temporary resources. Shared resources and approved recovery copies require their own owner and retention decision.
