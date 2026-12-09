# Deja Worker specification: Probe executor

Phase 4 candidate; independent review pending. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/apps/probe).

## Existing role and exposure

The scheduled Worker uses shared `DB` for fenced observations, current state, atomic transition jobs, delivery claims and settlement and retention. Monitoring invokes its private test interface, which returns diagnostics without persisting observations or dispatching; scheduled `runChecks` persists and dispatches.  `CAS_PROBE`, Vault key, `EMAIL`, approved endpoints and VPC bindings are optional dependencies.

## Proposed contract and qualification

Target typed commands submit observations and claim/complete dispatch. Check enabled state, version, fingerprint, slot and credential at acceptance and egress. Late results cannot replace newer state. Drain schedules, tests and sends before revocation, migration or restore: final checks cannot retract in-flight calls. Native 14-day cleanup currently uses one age-based DELETE; page size is a proposed decision. Terminal job history uses bounded deletion. Qualify propagation, capacity and rollback.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.
