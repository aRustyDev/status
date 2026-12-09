# Deja backward stage analysis

Draft for phase 7, planned against `92614bb684376eb261d2743e68d1a44f7dd7ab38`; it is neither an approved stage specification nor evidence of implementation. Read it with the [target design](deja-microservices.md), [Worker index](deja-workers.md), [flows](deja-worker-flows.md), [data lifecycle](deja-data-flows.md), [permissions](deja-cloudflare-permissions.md), and [runtime analysis](deja-runtime-analysis.md). Phase 9 must reconcile this independently reviewed backward draft with the separately prepared forward draft before changing canonical stage composition. Owners, account grants, thresholds and platform contracts remain open unless explicitly assigned.

The external, hashed `runs/20261209-deja-design/source-evidence/status-plan` snapshot and its sibling `status-plan-digests.json` are historical **draft** evidence, not approved requirements or proof of current issue status. Verify the digests before use. Its earlier wire captures concern revision `892bee04f1ea0fca4d91eaccef79641b1330dc05`; the source baseline here is `37165ea57e6878502f650db43133aaf5f37d103d`. Repeat relevant tests against the actual candidate commit and configuration. Its prior wire/load/DNS PoC and the smaller architectural PoC below are separate results, not interchangeable stage gates.

## Production obligations and their prerequisites

The target is an Access-protected reader and admin, gateway, status, operations and monitoring APIs, qualified probe and approved delivery, retention, private backup Worker and Workflow, Access-checked fallback, D1 and private R2. Each release records candidate commit, environment, configuration, identity and resource scope, test results, owner and rollback decision. Access denial, application roles and resource checks apply to assets, APIs, fallback and deep links; Gatus-managed monitors stay read-only. Schedules, direct tests, redrive and egress remain off until their own gates pass. [Flows](deja-worker-flows.md) define the existing private interfaces and failure cases.

Production requires the hosted pilot evidence below plus real scoped recovery and rollout drills: verify export source and isolated restore target, manifest integrity and original Vault key held independently of Deja; stop and drain all writers and egress, quarantine restored jobs and claims, compare acknowledged writes and receipts, and reconcile provider effects with independent evidence before any egress resumes. A checksum is integrity evidence, not authenticity; empty logs do not prove no external send. Reconcile R2 snapshot/object and D1 audit after partial failure. Test fallback's Access enforcement, preview bypass, live and status failure eligibility and return to live. Keep prior assets and compatible schemas available during rollout; a rollback fences new writers and drains claims before the old writer is enabled. W-011 and W-012 apply below.

A private authority deployment is conditional, not a prerequisite for a useful Access slice or an automatic consequence of logical ownership. Before cutover inventory and fence **all** runtime raw D1 writers, including identity upserts, operations, monitoring, probe observations, dispatch, retention and any standalone legacy writer; stop and drain catalog sync, migrations, restore and other administrative exceptions. Restrict private caller grants by operation, principal and resource; qualify projection reads, additive schema, coexistence/rollback compatibility, and exactly one writer per command family. Record binding readback, receipts and audit before enabling each family. Roll back only after fencing the new authority and reconciling outbox, claims and uncertain effects. See [authority](deja-worker-authority.md).

A proposed publication relay requires a stable event ID, deduplication, ordered revisions, retry and independent consumer acknowledgement. Both a visible BSP create and explicit publish must atomically commit the proposed outbox event with the guarded domain mutation, audit and receipt; failed or zero-row guards produce no effects. Relay and machine intake are separate platform gates: qualify authenticated tenant/resource/audience and draft-only scope, schema, policy availability, ownership and consumer contract first; reject cross-tenant and unauthorized publication. An independently usable human Access path must not wait for those integrations. CAS, DNS and heartbeat also have separate target, authorization, ownership, credential rotation and operational gates; defer each if its guarantee is unavailable.

All supported receipt replay must preserve the existing method, path, query and **raw body bytes**, including whitespace, in the request hash. Same actor/key/hash returns the recorded result where supported; a changed hash conflicts. A typed canonical encoding is a versioned migration with explicit old/new compatibility and rollback tests, not a silent replacement. Direct channel tests can have uncertain external effects and are not queued jobs; operator redrive applies only to eligible queued work. Reconcile uncertain sends against providers, never blindly replay email or actions, and use webhook deduplication only where the receiver actually supports it.

## Backward stage composition

A = active role; E = embedded logical role in the named shared composition; D = deferred; optional roles have independent qualification. The baseline is JS/TypeScript; bounded Rust/Wasm is conditional on the [runtime qualification](deja-runtime-analysis.md), and all Wasm is Rust. Active can mean an existing deployment used in an isolated fixture; it does not imply a new deployment.

| Role | Production | MVP | Prototype | PoC |
| --- | --- | --- | --- | --- |
| Gateway, reader UI, admin UI, status API, operations API | A: protected, compatible topology | A: hosted pilot | A: isolated route and mutation tests | A: one protected synthetic board and minimal operations |
| Monitoring API and probe | A: approved checks and fenced results | A: pilot qualified checks | A: isolated fixtures and fault cases | A in existing composition, schedules and egress disabled unless separately qualified |
| CAS helper | Optional A after private target and credential gates | Optional A after same gates | Optional A with mock provider | D |
| Backup Worker and Workflow | A: private export, verify and exercised restore | A: private fixture and restore qualification | A: isolated backup fixture, Workflow embedded | A in existing composition; disabled, no recovery claim |
| Fallback | A: protected snapshot and failure qualification | A: isolated snapshot/failure fixture | A: isolated Access and failure fixture | A in existing composition; disabled or unused |
| Authority | E shared D1 or A only after full cutover gate | E shared D1 or A only after independently qualified cutover | E in shared D1 | E in shared D1 |
| Dispatch and retention | E in probe or qualified separate role | E in probe/authority; approved sinks only | E with mock sinks and isolated jobs | E in probe, schedules and egress off |
| Publication relay | E or separate only after consumer gate | E or separate only if qualified | D | D |
| Machine intake | A only after independent contract gate | D pending contract | D | D |
| Preview dispatcher | A auxiliary where previews operate | A auxiliary for pilot qualification | A auxiliary for isolated previews | A auxiliary if preview used; never a production dependency |
| Standalone legacy | A alternate rollback if retained; fenced | A compatible alternate, fenced | A compatible alternate, fenced | A alternate only; fenced |

### MVP: hosted pilot

Prerequisites are Prototype candidate evidence, scoped human ownership, qualified Access, approved endpoints/sinks and credentials, pilot workload and error budgets, retention and telemetry, plus W-004–W-010. Demonstrate pilot reader/admin and role denial, compatibility across old/new assets and API routes, monitor fencing, delivery retry/cancellation/history and approved-sink behavior. Test private backup and fallback with isolated fixtures; a successful health check alone proves neither export nor restore. Qualify heartbeat only if enabled; otherwise keep it disabled and do not claim W-008. Keep shared D1 unless the independent authority cutover gate passes. Machine intake, relay and external integrations are not implied by the pilot.

### Prototype: correctness and fault evidence

Use synthetic isolated fixtures to qualify reader list **including paging**, detail independently, polling and compatibility routes; separately test authorization, stale versions, lost response and exact receipt replay across both clients. Exercise guard failure with no audit/receipt/outbox, visible create and publish atomic outbox when the proposed relay is implemented, probe version/fingerprint fencing, bounded target tests and timeout/fault handling. Use mock delivery, backup and fallback; demonstrate denied Access and protected snapshot behavior, stopped schedules and safe rollback. If the candidate lacks an outbox or platform consumer, record these as deferred rather than calling the relay qualified. W-004–W-006 depend on the earlier scoped work below.

### PoC: independent minimal slice

In one disposable Access-protected environment create one synthetic board and draft, publish it as an operator and read the committed projection as a viewer. Verify draft exclusion, viewer write denial, audit, supported receipt replay, changed-hash conflict and stale mutation handling. This proves the bounded human slice only; it does not establish hosted capacity, wire compatibility, DNS execution, delivery, backup or production recovery. Keep nonessential schedules, egress and integrations disabled. Prior status-plan wire/load/DNS proofs are independently scoped and must not be presented as results of this slice.

## Draft work dependencies and acceptance

These references trace the snapshot's native blockers; they are not a claim that issues remain open or that their acceptance has passed. Record exact scenario, source/candidate revisions, configuration, inputs and artifacts when qualifying each issue. Existing tracked issue mappings and full acceptance scenarios remain in the hashed snapshot.

| Work | Depends on | Evidence needed for this candidate |
| --- | --- | --- |
| [W-001 / #146](https://github.com/aRustyDev/status/issues/146) | None | Pin client/source versions and route fixtures; reproduce byte/status contracts rather than reuse earlier captures. |
| [W-002 / #147](https://github.com/aRustyDev/status/issues/147) | W-001 | Scoped D1 workload, capacity and traces with environment and limits recorded. |
| [W-003 / #148](https://github.com/aRustyDev/status/issues/148) | W-001 | Decision and isolated allowlisted DNS execution boundary; no DNS guarantee inferred. |
| [W-004 / #149](https://github.com/aRustyDev/status/issues/149) | W-001 | Candidate reader list and paging, detail, poll and wire compatibility, each independently exercised. |
| [W-005 / #150](https://github.com/aRustyDev/status/issues/150) | W-001 | Atomic operator save, audit, guards and exact replay across both clients. |
| [W-006 / #151](https://github.com/aRustyDev/status/issues/151) | W-002 | Configuration change and in-flight probe fencing, health and stale-result rejection. |
| [W-007 / #152](https://github.com/aRustyDev/status/issues/152) | W-005, W-006 | Delivery retries, cancellation and history with current endpoint/version and ambiguous-send reconciliation. |
| [W-008 / #153](https://github.com/aRustyDev/status/issues/153) | W-005, W-006 | Passive heartbeat authorization, replay/freshness and credential rotation; only if enabled. |
| [W-009 / #154](https://github.com/aRustyDev/status/issues/154) | W-004, W-006 | Reconciled history, retention and reporting with pending jobs and deduplication horizons protected. |
| [W-010 / #155](https://github.com/aRustyDev/status/issues/155) | W-004–W-009 | Hosted pilot role, asset, monitoring, delivery and workload evidence, with candidate scope and thresholds. |
| [W-011 / #156](https://github.com/aRustyDev/status/issues/156) | W-007, W-009, W-010 | D1 primary-loss drill and reconciliation of acknowledged writes and external effects. |
| [W-012 / #158](https://github.com/aRustyDev/status/issues/158) | W-010, W-011 | Qualified release and explicit compatible rollback gate, fenced writers and recovery evidence. |
| [W-013 / #157](https://github.com/aRustyDev/status/issues/157) | W-003, W-010 | Owned decision on remaining Node parity and explicit deferments, not implied feature support. |

## Bootstrap, cleanup and temporary work

For **each** stage an operator independently establishes account/tier eligibility, identity, separate state backend and recovery access; verify resource scopes and owners against [permissions](deja-cloudflare-permissions.md). Prefer OpenTofu or Terraform where supported; the operator records manual self-service Access, DNS, route, grant and secret steps where provider coverage is absent. Provision isolated D1 and additive migrations, private R2, Workers and bindings, externally held keys and fixture credentials, then Access policy and routes. Confirm resource IDs, issuer/audience and negative authorization before the first synthetic operation; keep schedules and egress off until their specific acceptance gates. Record candidate, configuration, manual actions and readback without secrets. Rehearse rollback to a compatible version and teardown. This is a proposed path, not an exercised bootstrap claim. Provider-only enablement, quota exceptions, recovery or deletion guarantees are open: qualify self-service, narrow the supported envelope or defer the capability with an owner; do not depend on Support or a provisional platform service.

For every stage, **before** execution inventory shared and run-owned resources, obtain scoped credentials, identify cleanup owner, isolate synthetic data and mock sinks, fence previous writers and set limits. **During** execution tag fixtures, bound schedules and egress, observe claims and Workflow instances, stop on integrity or authorization failure and reconcile uncertain effects. **After** execution stop entry, schedules, direct tests and redrive; drain or quarantine work, reconcile effects and backups, revoke test credentials and leases, remove only owned routes, bindings, data and fixtures under retention rules, and record independent readback. Readback establishes observable configuration only, not provider or recipient disposal.

| Temporary mechanism | Replacement condition and accountable retirement | Receipt |
| --- | --- | --- |
| Synthetic board, mock sinks and fixture credentials | Stage owner retires after candidate evidence and no live claims; preserve sanitized evidence only. | Inventory and deletion/readback, revoked credential and mock sink reconciliation. |
| Shared-D1 logical authority | Authority owner retires raw runtime bindings only after complete cutover gate; administrative access remains controlled and drained. | Writer inventory, binding and grant readback, one-writer proof, receipt/outbox and rollback drill. |
| Legacy alternate writer and old assets | Release owner retains through compatibility and rollback window; retire only after approved rollback horizon. | Disabled writer/route, drained claims, retained or removed asset/version readback and release decision. |
| Preview dispatcher, selector lease and shared fixtures | Preview owner retires each variant after test and drain; shared dispatcher remains while previews operate. | Lease/route revocation, owned fixture cleanup and credential readback. |
| Mock backup, fallback snapshots and restore target | Recovery owner retires after isolated drill and reconciliation; never remove the last approved recovery copy by accident. | Workflow/claim state, object and target inventory, authorized deletion/readback and external-effect reconciliation. |
| Provisional relay or machine adapter | Contract owners replace fixture with qualified independent consumer/identity contract or keep disabled. | Drained event IDs, consumer acknowledgement, revoked fixture grants and configuration readback. |

Advance each slice through working, observed, refined, assured, secured and fine-tuned increments; tuning follows correctness and measured need. Fresh independent review of this draft and separate forward planning remain required; this document does not assert either has occurred.
