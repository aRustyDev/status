# Deja Worker specification: Fallback Worker

Phase 4 review accepted revision `3fdf5981e8a617771423f1fcbbcac811dd89da4d` for progression; later changes require their own review and no product approval is implied. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/fallback).

## Existing role and exposure

The Worker uses `GATEWAY`, private `FALLBACK_BUCKET` and `ASSETS`. Preview-header requests bypass fallback first. For `GET /` accepting HTML it probes live gateway and then status: either 5xx, timeout or exception invokes Access validation before serving `fallback/current.json`; non-5xx unsuccessful responses propagate. Protected fallback paths also validate Access. Operations uses ETag conditional R2 put and retains the last good copy on failure; R2 and D1 audit are not atomic.

## Proposed contract and qualification

Immutable generation objects and a pointer are proposed. Reconcile partial object/audit updates; never serve an unauthenticated snapshot or handle writes/admin. Test conditional-put failure, stale copy, denial and live recovery.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.

## Reconciled stage composition

See the [canonical reconciliation](deja-stage-reconciliation.md) for shared dependencies, evidence scope, owners and cleanup. These are proposed gates, not completed tests.

| Stage | Composition and acceptance |
| --- | --- |
| PoC | May exist; disabled or unused. |
| Prototype | Isolated Access, snapshot and failure fixtures. |
| MVP | Enable after actual-resource protected fallback qualification. |
| Production | Qualified fallback; preserve last-good snapshot during rollback. |

Dependencies and retirement: qualify the relevant upstream bindings, authorization and scoped fixtures before enablement; stop and drain work, reconcile uncertain effects, revoke fixture grants and verify scoped readback before retiring temporary resources. Shared resources and approved recovery copies require their own owner and retention decision.
