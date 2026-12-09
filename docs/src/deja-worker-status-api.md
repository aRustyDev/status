# Deja Worker specification: Status API

Phase 4 candidate; independent review pending. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/worker).

## Existing role and exposure

Gateway `STATUS_API` serves reader data and can upsert human identities in shared `DB`: it is physically a D1 writer.

## Proposed contract and qualification

Move identity upserts to authority commands and use a confined public-board projection without raw `DB`. Fail closed on authorization/dependency failure and test causal read-after-write, draft exclusion and binding removal.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.
