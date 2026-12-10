# Deja reconciled delivery stages

See the [implementation roadmap](deja-implementation-roadmap.md) for milestones, delivery loops and stage bootstrap.


See the [Worker-stage implementation tasks](deja-worker-tasks.md) for dependencies, acceptance and cleanup.
Phase 9 reconciliation of the independently reviewed [forward](deja-stage-forward.md) and [backward](deja-stage-backward.md) drafts at candidate `056699e03a26268079838c7dbc57b0cbd168376d`, informed by the phase 9 analysis. The drafts remain unchanged. This is a proposed delivery composition, not evidence of implementation, approval or deployment. Historical `status-plan` is draft evidence; its captures and prior PoC have their own revision and scope. Requalify each claim on the actual candidate, environment and configuration. See [system design](deja-microservices.md), [flows](deja-data-flows.md), [permissions](deja-cloudflare-permissions.md) and [runtime](deja-runtime-analysis.md).

## Findings and dispositions

| Finding and authoritative sources | Disposition and downstream effect |
| --- | --- |
| Forward PoC omits non-serving components; backward lists existing physical roles ([forward](deja-stage-forward.md), [backward](deja-stage-backward.md)). | Gateway, reader, admin, status and operations serve the proof. Monitoring, probe, dispatch, retention, backup/Workflow and fallback can physically exist but remain disabled outside it. Specs and runtime matrix distinguish presence from enablement. |
| Prototype and MVP capability timing differs (both drafts). | Prototype uses isolated fixtures; MVP enables each path only after its own qualification. Production operates the qualified set. CAS is deferred at PoC, fixture-only at Prototype and conditional thereafter. |
| Relay and machine intake timing differs (both drafts; [data lifecycle](deja-data-flows.md)). | Relay is deferred through Prototype except atomic fixture experiments, optional thereafter. Machine draft is disabled in the MVP baseline; an isolated expanded-pilot experiment may qualify it; production requires its own contract. It is separate from heartbeat. |
| Preview and legacy roles differ in stage tables (both drafts). | Preview dispatcher is an optional isolated auxiliary, never a production dependency; a PoC preview may use it. Standalone legacy is a fenced alternate writer; UI rollback alone never activates it. Retire a variant without deleting the shared dispatcher. |
| Logical and physical authority are easily conflated ([authority](deja-worker-authority.md), both drafts). | Keep logical authority embedded over shared D1 unless independent cutover succeeds. Inventory and fence all writers and administrative exceptions, remove every non-authority runtime raw D1 binding including CAS and read callers, test confined replacements and one writer per command family. Shared D1 itself is not retired by binding replacement. |
| Historical gates versus narrowed pilot ([forward](deja-stage-forward.md), [backward](deja-stage-backward.md)). | Preserve W-001–W-013 direct edges in the drafts: W-008 blocks W-010; W-010 blocks W-011 and W-012. A narrowed pilot does not satisfy them. W-003 and scheduler qualification are operational prerequisites for DNS-dependent release, not new historical edges. W-013 is separate from W-012. |
| Evidence and correctness differ in emphasis (both drafts; [flows](deja-worker-flows.md)). | Require local and hosted PoC, primary or causal reads, role and Origin denial; Prototype maintenance and strict in-flight drain, Vault first use and rotation, backup launch ambiguity; hosted W-010 session expiry and two-slot DNS. Preserve raw request hashes and authorized receipt replay, compound monitor editor and atomic probe/transition behavior, and both visible create and explicit publication paths. |
| Platform integration ownership and scope remain open ([system design](deja-microservices.md), [forward](deja-stage-forward.md)). | Track each versioned contract below with producer, consumer, scope, evidence and accepted owner; unknown ownership remains open. Independent Access remains usable. RPO 24h and RTO 4h are proposals, requiring owner approval and measurement. |
| Temporary resources have different ownership and lifetimes (both drafts; [permissions](deja-cloudflare-permissions.md)). | Drain, reconcile, revoke and verify readback. Preserve approved recovery copies while deleting isolated targets; retain old assets through rollback separately from fencing the legacy writer. Relay fixture cleanup cannot substitute for independent consumer acknowledgments. Readback does not prove provider or recipient disposal. |

## Canonical stage composition

Active means serving or operating only within the stated qualified scope; physical presence does not imply enablement. All stages use JS/TypeScript unless the [runtime qualification](deja-runtime-analysis.md) establishes an alternative. Ownership assignments remain open until accepted.

| Role | PoC | Prototype | MVP | Production |
| --- | --- | --- | --- | --- |
| Gateway, reader UI, admin UI, status and operations APIs | Active protected synthetic human slice | Active isolated route, role and mutation fixtures | Active bounded hosted pilot | Active qualified release |
| Monitoring and probe; dispatch and retention embedded in probe | May exist, schedules and egress disabled | Isolated fixtures and mock sinks | Individually qualified checks, delivery and retention only | Qualified operations; separate deployment only if justified and qualified |
| Backup Worker and Workflow; fallback | May exist but disabled or unused | Isolated backup and protected fallback fixtures | Enable only after isolated actual-resource qualification | Qualified recovery and fallback |
| CAS | Deferred | Optional mock fixture only | Conditional qualified private helper | Conditional qualified private helper |
| Authority | Embedded logical boundary, shared D1 | Same | Same unless independent cutover qualifies | Same unless independent cutover qualifies |
| Publication relay | Deferred | Deferred except atomic fixture experiments | Optional, independently qualified | Optional, independently qualified |
| Machine draft intake | Deferred | Deferred | Disabled baseline; isolated expanded-pilot experiment only | Conditional independent contract |
| Preview dispatcher | Optional isolated auxiliary | Optional isolated auxiliary | Optional isolated auxiliary | Optional auxiliary where previews operate |
| Standalone legacy | Fenced alternate | Fenced alternate | Fenced compatible alternate | Fenced alternate if retained |

PoC accepts one protected synthetic board: an operator drafts and publishes, a viewer reads the committed projection, and denial, stale version, audit and exact raw-request replay are proven in local workerd and isolated hosted scope. Prototype adds independently tested reader paging/detail/poll, native and BSP contracts, maintenance, roles, probe fencing, Vault initialization and rotation, strict in-flight drain and backup launch ambiguity. MVP requires scoped owners, candidate and workload evidence, endpoint approval, hosted role and asset tests and separately qualified monitoring, delivery, retention, backup and fallback. Full W-010 additionally requires real session expiry and two real DNS slots around an answer change, duplicate slot rejection and explicit unknown on runner failure. Production adds W-011 primary-loss reconciliation and W-012 compatible forward/back/forward release; recovery reopens only after writer and egress fencing, independent restore target, original Vault verifier, receipts and uncertain effects are reconciled. The [forward draft](deja-stage-forward.md) specifies hosted scenarios; the [backward draft](deja-stage-backward.md) retains the complete historical dependency table.

## Feature tracks and integration gates

| Track | Producer → consumer; dependencies and evidence |
| --- | --- |
| Protected reader and operator timeline, F-001/F-002/F-006 | Human → Gateway/UI → status and operations. W-001, W-004, W-005; role, Origin, asset compatibility, exact authorized replay and causal reads. |
| Observations and runners, F-003/F-004 | Monitoring configuration → probe → status projection. W-002/W-006; version/fingerprint fencing, atomic transition, maintenance and late/duplicate tests. DNS also needs W-003 and qualified scheduler, without changing issue edges. Heartbeat W-008 has independent identity and rotation gates. |
| Delivery and history, F-005/F-007 | Probe/operations → dispatch and retention → approved destinations and reader. W-007/W-009; strict drain, uncertain-send reconciliation, current configuration, pending jobs and retention horizons. |
| Recovery and release, C-006 | Backup Workflow → private recovery copy → independently confirmed restore target; W-010 → W-011 → W-012, with W-007/W-009 prerequisites. Test lost launch reply and same-key retry against exactly one Workflow, marker and audit. Keep external Access, configuration, keys and Gatus separately recoverable. |
| Remaining parity, F-008 | W-013 decision follows W-003 and W-010; it is not implied by W-012 or Workers capability. |
| MaPi | Identity issuer → Deja: versioned issuer/audience, tenant mapping, rotation, expiry, revocation and outage; independent Access recovery. Identity owner open. |
| Melange | Policy producer → Deja authorization: scoped principal/resource/action and version/freshness, denial, revocation and unavailable policy tests. Policy owner open. |
| Cygnus | Secrets service → Deja: scoped credential versions, independent bootstrap, rotation, cache expiry and outage. Secrets owner open. |
| Aethersprite | Deja outbox/relay → webhook consumer: versioned schema, stable IDs, revisions, signing, durable independent receipts, deduplication, retry and ordering. Webhook owner open. |
| Fulcrum | Flag assignment → Deja: versioned assignment and outcome, scoped bucketing, single assignment authority and safe outage fallback. Flag owner open. |

For every expanded pilot, record the owner, producer, consumer, exact scope, candidate revision and evidence; a missing owner is an open gate. Visible create and explicit publish atomically commit guarded mutation, audit, receipt and any proposed outbox event; failed guards have no effects. Delivery or projection lag cannot undo publication. Preserve method, path, query and raw body bytes in supported receipt hashes; typed canonical encoding requires a versioned migration and rollback contract.

## Bootstrap and retirement

At each stage an operator independently establishes account/tier eligibility, identity, state backend and recovery access, verifies scoped grants and quotas, provisions isolated D1 and migrations, private bindings, secrets and Access before routes, and runs the protected smoke test with schedules and egress off. Prefer qualified self-service infrastructure provisioning; record manual steps and actor. Defer or narrow any capability requiring provider-only enablement, recovery or deletion. Support intervention is not a normal dependency. Each stage records scope, configuration, candidate, owner, rollback and cleanup evidence without secrets.

Before retirement stop entry, schedules, direct tests and redrive; drain claims and sends, fence late writers, quarantine and reconcile uncertain effects, then revoke credentials and leases and remove only owned resources with scoped readback. Retain recovery copies under the approved policy; delete isolated restore targets only with recovery-owner authorization. Preserve old assets through the rollback horizon while keeping the legacy writer fenced. A private authority replaces bindings only after cutover tests; shared D1 remains. Relay fixture cleanup requires independent consumer acknowledgments and event reconciliation. Empty logs and local deletion do not establish provider-side or recipient disposal. Open owners, thresholds, provider limits and disposal guarantees remain implementation gates.
