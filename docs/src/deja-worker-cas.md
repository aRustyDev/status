# Deja Worker specification: Optional CAS helper

Phase 4 review accepted revision `3fdf5981e8a617771423f1fcbbcac811dd89da4d` for progression; later changes require their own review and no product approval is implied. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/probe/src/cas-worker.ts).

## Existing role and exposure

Private helper receives probe calls through `CAS_PROBE`; it reads check and credential-current state through write-capable `DB`. The inspected request path is not asserted to write. Probe passes `checkId`, `checkVersion` and a scoped credential snapshot; unrecognized fields, including caller-supplied provider fields, are rejected. The helper derives the provider from approved endpoint configuration. Private destination bindings may be needed. The target response body passes through unchanged; only selected headers are filtered, so do not treat or log the body as sanitized.

## Proposed contract and qualification

Replace raw D1 with a scoped credential-current/check projection before claiming confinement. Keep routes, development URLs, logs and traces disabled. Reject stale credentials and destinations; drain before rollback and qualify synthetic CAS tests.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.

## Reconciled stage composition

See the [canonical reconciliation](deja-stage-reconciliation.md) for shared dependencies, evidence scope, owners and cleanup. These are proposed gates, not completed tests.

| Stage | Composition and acceptance |
| --- | --- |
| PoC | Deferred. |
| Prototype | Optional mock provider fixture only. |
| MVP | Optional after private target, credential and confinement gates. |
| Production | Optional qualified helper; disable readiness and drain external stages before retirement. |

Dependencies and retirement: qualify the relevant upstream bindings, authorization and scoped fixtures before enablement; stop and drain work, reconcile uncertain effects, revoke fixture grants and verify scoped readback before retiring temporary resources. Shared resources and approved recovery copies require their own owner and retention decision.

<!-- OBS-v1 -->
## Worker observability acceptance

Keep native logs and traces disabled. Prove safety with restricted caller evidence and independent review of each substitute. No response bodies or provider details may enter diagnostics. See [Deja OBS-v1](deja-observability.md#sig-cas).
