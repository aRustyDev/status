# Deja Worker specification: Operations API

Phase 4 review accepted revision `3fdf5981e8a617771423f1fcbbcac811dd89da4d` for progression; later changes require their own review and no product approval is implied. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/worker).

## Existing role and exposure

Gateway `API` reaches identity `/api/v1/auth/me`, incidents, maintenance, monitor editor create/edit, Vault, channels, backups and fallback publication. Operations writes shared `DB`, including first-use Vault verifier writes, and may use `BACKUPS`, `FALLBACK_BUCKET`, `EMAIL`, approved destination bindings and the Vault key. Browser mutations enforce Origin and roles.

## Proposed contract and qualification

Keep compound editor mutations, associations, audit and receipt atomic. BSP create with `draft=false` and explicit publish are distinct visible operations; each needs a proposed outbox event in the same guarded D1 batch as mutation, alias where applicable, audit and receipt. No platform publication outbox exists today. Exact-key same-hash replay returns the receipt; conflicting replay is rejected where supported; a zero-row guard creates no side effects. Direct channel tests synchronously call providers; history is best effort and a lost reply is uncertain. Fence and drain tests during recovery.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.

## Reconciled stage composition

See the [canonical reconciliation](deja-stage-reconciliation.md) for shared dependencies, evidence scope, owners and cleanup. These are proposed gates, not completed tests.

| Stage | Composition and acceptance |
| --- | --- |
| PoC | Guarded human mutation, audit and raw-byte receipt replay. |
| Prototype | Compound editor, maintenance, Vault and backup launch ambiguity fixtures. |
| MVP | Hosted authorized operations and qualified delivery/recovery paths. |
| Production | Qualified operations; drain commands and reconcile receipts before rollback. |

Dependencies and retirement: qualify the relevant upstream bindings, authorization and scoped fixtures before enablement; stop and drain work, reconcile uncertain effects, revoke fixture grants and verify scoped readback before retiring temporary resources. Shared resources and approved recovery copies require their own owner and retention decision.
