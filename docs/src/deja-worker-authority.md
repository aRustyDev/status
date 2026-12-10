# Deja Worker specification: Conditional private authority

Phase 4 review accepted revision `3fdf5981e8a617771423f1fcbbcac811dd89da4d` for progression; later changes require their own review and no product approval is implied. [Index](deja-workers.md) · [flows and contracts](deja-worker-flows.md) · [seams](deja-service-seams.md). Existing code: [pinned source](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d/packages/shared).

## Existing role and exposure

Proposed only: one private runtime D1 mutation principal and compartmentalized typed reads. Operations, status and monitoring identity upserts, monitor/editor commands, probe observations and dispatch claims must migrate. CAS must lose raw D1. Standalone legacy is an alternate physical writer; deployment migrations, endpoint/Gatus synchronization and restore remain separately fenced administrative writers.

## Proposed contract and qualification

Proposed contract stems `identity`, `board-projection`, `monitor-projection`, `credential-current`, `domain-command`, `observation`, `dispatch` and `publication-relay` are not implemented URLs or agreed schemas. Bind caller identity, audience, resource scope, schema version, errors and retries; no generic SQL. Guard mutation, audit, receipt and applicable outbox in one batch. Remove all other runtime raw D1 bindings before claiming confinement. Cut over by family with compatible schema, shadow comparison, drain and fence, receipt checks and compatible rollback.

## Operations

Record correlation, outcome, version and latency without credentials, bodies, signed URLs or sensitive content. Fail closed with generic dependency errors. Retry ambiguous effects only with documented deduplication or reconciliation. Verify bindings, configuration and dependencies before readiness; qualify account limits, permissions, rollback and isolated recovery. The Deja design lead owns unresolved decisions until an operational owner accepts them. See [flows](deja-worker-flows.md) for contracts and recovery.

## Minimum binding contract for the proposed authority

This is the required v1 contract for the conditional cutover, not an implemented API. Provision a distinct named authority entrypoint and binding for each role in the table: operations, monitoring, status, probe, CAS and relay. Each entrypoint exposes only its fixed allowlist; configuration must bind it only to that role, and deployment checks must prove forbidden entrypoints are absent. A generic service binding does not authenticate a caller to the callee, and request-supplied caller names cannot widen these capabilities. Every request carries `schemaVersion: 1`, `requestId` and `tenantId`. Human or machine requests also carry a verifiable end-user assertion, not a caller-asserted role: authority independently verifies issuer, signature, expiry, audience, tenant and subject, resolves current role and checks resource and operation. Background entrypoints operate only under their configured service capability and scoped resource guards. A policy or identity dependency that cannot establish current authorization fails closed. Named entrypoints, isolated deployment configuration and tests proving cross-role denial are prerequisites, not deployed functionality.

| Binding caller | Allowed operation | Minimum input beyond envelope | Minimum successful result |
| --- | --- | --- | --- |
| Operations, monitoring, status | `identity.upsert` | verified issuer, subject and display identity | principal ID, role, identity version |
| Status | `board.read` | board ID, optional minimum revision/bookmark | committed public projection, revision, bookmark; no drafts or secrets |
| Operations | `board.readAdmin`, `monitor.read`, `domain.execute` | resource ID; command name, validated payload, expected version, idempotency key and receipt hash over method, path, query and raw body bytes for mutation; canonical encoding requires a versioned migration | authorized projection or resource ID, new version, receipt and outcome |
| Monitoring | `monitor.read`, `monitor.execute` | monitor/check ID; command, expected version, key and hash for mutation | authorized configuration excluding plaintext, or resource ID, version and receipt |
| Probe | `monitor.due`, `monitor.read`, `credential.resolve`, `observation.accept`, `dispatch.claim`, `dispatch.settle`, `retention.prune` | check/job ID and version, scheduled slot and endpoint fingerprint; credential reference for resolution; fenced result for acceptance; claim token and outcome for settlement; bounded cutoff and limit for prune | approved check projection; scoped credential snapshot; accepted version and job IDs; lease token/expiry; settlement receipt; or deleted count and continuation |
| CAS helper | `monitor.read`, `credential.current` | check ID/version, endpoint fingerprint, credential reference/version/nonce | approved check projection or boolean current; never a mutation grant or arbitrary credential lookup |
| Publication relay | `publication.claim`, `publication.settle` | event ID or bounded claim limit; lease token and outcome for settlement | immutable event ID, resource revision, payload, lease expiry; settlement receipt |

No caller receives generic SQL, unscoped scans, another tenant's projection or arbitrary Vault plaintext. `credential.resolve` is restricted to probe's approved saved check and current endpoint and returns only the needed credential and reference/version/nonce, over the private binding; never cache across revocation or log it. CAS gets the credential directly from probe, and `credential.current` only confirms that exact reference. Both deny stale, disabled, mismatched or unauthorized configuration. Board and monitor reads redact secrets and enforce the caller's resource scope. Human/machine grants must be checked independently of the binding.

Responses use `{schemaVersion, requestId, result}` or `{schemaVersion, requestId, error: {code}}` with no sensitive details. Invalid input is `400 INVALID`; denied or wrong audience/scope is `403 DENIED`; absent resource is `404 NOT_FOUND`; stale version/fingerprint/slot, expired lease or conflicting key/hash is `409 CONFLICT`; unavailable policy, database or dependency is `503 UNAVAILABLE`; deadline expiration is `504 TIMEOUT`. A timeout does not prove a mutation failed: retry the identical actor, operation, key and hash and retrieve its receipt. Same-key same-hash returns the original receipt without new effects; same key with a different hash conflicts. Claim and settlement retries use stable job/event IDs and lease tokens; expired or replaced claims cannot settle. Guard mutation, version, applicable audit, receipt and outbox in one D1 batch; a zero-row guard returns conflict and emits nothing. Compatibility and actual wire paths must be agreed and tested before enabling this binding.

## Reconciled stage composition

See the [canonical reconciliation](deja-stage-reconciliation.md) for shared dependencies, evidence scope, owners and cleanup. These are proposed gates, not completed tests.

| Stage | Composition and acceptance |
| --- | --- |
| PoC | Logical ownership embedded over shared D1. |
| Prototype | Shared D1; guarded atomic fixture experiments. |
| MVP | Shared D1 unless independently qualified private cutover. |
| Production | Shared D1 or qualified private cutover; fence writers, replace bindings and verify one writer. |

Dependencies and retirement: qualify the relevant upstream bindings, authorization and scoped fixtures before enablement; stop and drain work, reconcile uncertain effects, revoke fixture grants and verify scoped readback before retiring temporary resources. Shared resources and approved recovery copies require their own owner and retention decision.
