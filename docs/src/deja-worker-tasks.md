# Deja Worker-stage implementation tasks

See the [architecture decision register](deja-architecture-decisions.md) for decision status, owners and gates.

See the [implementation roadmap](deja-implementation-roadmap.md) for milestones, delivery loops and stage bootstrap.

Phase 10 conversion of the [reconciled stage composition](deja-stage-reconciliation.md), [Worker specifications](deja-workers.md), [forward](deja-stage-forward.md) and [backward](deja-stage-backward.md) analyses. These are proposed tasks, not implementation or measured results. The [data lifecycle](deja-data-flows.md), [permissions](deja-cloudflare-permissions.md), [flows and contracts](deja-worker-flows.md), and [runtime analysis](deja-runtime-analysis.md) govern their scope. Existing status-plan captures are historical evidence only; repeat acceptance against the candidate and environment. All owners below remain **open until accepted**. A task is complete only with an evidence receipt recording candidate revision, stage, environment, configuration, actor, scope, results, exclusions, cleanup and outstanding decisions. A stage exit requires its applicable acceptance evidence; optional investigations do not block it unless the stage chooses their capability.

## Execution and cleanup contract

Each task in this document inherits the following independently verifiable pre-, during- and post-execution requirements; its task-specific acceptance and dependencies supplement them. **Before:** name an accountable operator and cleanup owner; inventory and tag owned resources, baseline shared state, establish independent access, approved synthetic data, bounded workload, permissions, rollback and recovery policy. **During:** restrict scope and egress to approved targets, keep an inventory of credentials, claims and effects, record candidate and failures, and stop on integrity or authorization failure. **After:** stop entry, schedules, direct tests and redrive; drain in-flight work, fence writers, reconcile uncertain effects with independent receipts, revoke temporary credentials and leases, delete only task-owned fixtures and resources subject to recovery retention, and verify scoped control-plane readback. Record residual provider or recipient disposal uncertainty; empty logs are not proof of disposal. Retain recovery copies under approved policy and preserve old assets through the rollback horizon. These requirements apply even to a deferred-role check: verify disablement and record no owned resource to retire where applicable.

## Bootstrap and shared gates

<a id="t-boot"></a>

### T-BOOT — Fresh environment and teardown

**Dependencies:** independent operator account and recovery identity, state backend and secret custody; account/tier and access owner open. **Action:** for each stage establish isolated D1 and migrations, private bindings and storage, scoped secrets and Access before routes, preferably using qualified Terraform/OpenTofu; document manual self-service actions, grant scope, quota and actor. Keep schedules and egress off until protected positive and negative smoke tests pass. Qualify endpoint ownership and resource IDs, separate control-plane grants from runtime bindings and application roles, and verify issuance, rotation and revocation. **Acceptance:** a second operator can recreate the stage with recorded candidate, exact environment, grants and smoke receipts, roll back and tear down owned resources with readback. Qualify actual D1 export permission naming, R2 lifecycle, route/Custom Domain scope and account limits; defer or narrow features requiring unverified provider-only help. Source: [permissions](deja-cloudflare-permissions.md).

<a id="t-poc"></a>

### T-POC — Protected synthetic serving slice

**Dependencies:** T-BOOT, T-SEC. **Action:** implement one synthetic human draft and explicit publication through Gateway, admin and Operations, with logical authority embedded over shared D1; reader and Status API serve its committed projection using primary or causal reads. **Acceptance:** separate local workerd and isolated hosted receipts demonstrate operator publish, viewer read, draft exclusion, denied role and Origin, stale guard, audit and exact raw-request replay; disabled background roles have no schedules or egress. This limited slice does not complete W-001, W-004 or W-005. Its teardown follows the shared cleanup contract and T-RETIRE-FIX. Sources: [reconciliation](deja-stage-reconciliation.md#canonical-stage-composition), [forward draft](deja-stage-forward.md).

<a id="t-wire"></a>

### T-WIRE — Historical wire baseline

**Dependencies:** none. **Action:** pin upstream and candidate, capture native UUID and BSP numeric alias routes, status and byte fixtures. **Acceptance:** independently repeat comparisons and identify unsupported contracts. Source: [W-001 / #146](https://github.com/aRustyDev/status/issues/146).

<a id="t-capacity"></a>

### T-CAPACITY — Capacity and traces

**Dependencies:** T-WIRE. **Action:** measure D1/Workers workload and traces against documented scope and limits. **Acceptance:** a full W-002 receipt exercises 25, 100 and 250 monitors at 60-second intervals, representative history and D1 row counts, cold and warm behavior, saturation and backlog, with reproducible candidate, environment, workload, thresholds, sample counts and failures; distinguish these measurements from prior captures. A smaller fixture is a scoped subset, not W-002 completion. Source: [W-002 / #147](https://github.com/aRustyDev/status/issues/147). Analysis may run independently, but its evidence is required for T-PROBE and full hosted exit.

<a id="t-dns"></a>

### T-DNS — DNS boundary and scheduler

**Dependencies:** T-WIRE; scheduler qualification for actual release. **Action:** decide and qualify an allowlisted DNS execution boundary and controlled test endpoint. **Acceptance:** authorized owner records boundary, denial and failure behavior; two real scheduler slots around an answer change produce exactly one observation each, duplicate slot is rejected, HTTPS continues and runner failure yields explicit unknown. Source: [W-003 / #148](https://github.com/aRustyDev/status/issues/148), [hosted acceptance](deja-stage-forward.md#w-010-hosted-acceptance). Decision analysis can run in parallel with T-CAPACITY; DNS remains disabled without evidence. This is an operational prerequisite, not a new historical issue edge.

<a id="t-sec"></a>

### T-SEC — Identity, routing and authorization

**Dependencies:** T-BOOT. **Action:** configure Gateway Access issuer/audience, auth/me, route precedence, private bindings, role/resource checks and Origin protection; verify preview isolation and `/admin` redirect. **Acceptance:** local JWT and separately hosted Access evidence show allowed viewer/operator/admin flows, denied roles and Origin, unknown API JSON 404, missing asset 404 and protected assets. Source: [Gateway](deja-worker-gateway.md), [permissions](deja-cloudflare-permissions.md).

<a id="t-read"></a>

### T-READ — Reader contracts

**Dependencies:** T-WIRE, T-SEC. **Action:** implement reader/status projection with primary or causal reads, draft exclusion and native/BSP compatibility. **Acceptance:** list including paging, detail and poll independently pass, including aliases, denial, projection freshness, empty-child behavior and maintenance. The full W-004 receipt covers all pinned cases; a subset is labeled as such. Source: [W-004 / #149](https://github.com/aRustyDev/status/issues/149), [Reader](deja-worker-reader-ui.md), [Status API](deja-worker-status-api.md).

<a id="t-write"></a>

### T-WRITE — Atomic human operations

**Dependencies:** T-WIRE, T-SEC. **Action:** implement guarded draft, visible create and explicit publish, compound monitor editor, maintenance, audit and receipt. Preserve method, path, query and raw body bytes in supported hashes; introduce typed canonical encoding only through an explicit versioned migration and rollback contract. **Acceptance:** both clients demonstrate stale guard rejection with zero mutation/audit/receipt/outbox effects, authorized same-actor/key/hash replay, conflicting hash rejection, lost reply recovery, atomic publication and causal read; any proposed outbox commits atomically. Source: [W-005 / #150](https://github.com/aRustyDev/status/issues/150), [Operations](deja-worker-operations-api.md), [authority](deja-worker-authority.md).

<a id="t-probe"></a>

### T-PROBE — Monitor and observation fencing

**Dependencies:** T-CAPACITY and T-BOOT; T-READ and T-WRITE are operational prerequisites for the cross-component maintenance acceptance, not new historical W-006 issue edges. **Action:** implement approved endpoint and scope admission and effect-time checks, configuration version/fingerprint and slot fencing, atomic observation/transition, diagnostic-only manual tests, bounded timeout and failure handling. Keep Gatus-owned monitors read-only. **Acceptance:** isolated disable, retarget, duplicate, late result, fault and timeout cases cannot commit stale or duplicate observations; commit one maintenance window and prove that same window appears correctly to the reader and changes probe behavior both during and after it; manual tests cause no observation or delivery. Source: [W-006 / #151](https://github.com/aRustyDev/status/issues/151), [Monitoring](deja-worker-monitoring-api.md), [Probe](deja-worker-probe.md).

<a id="t-delivery"></a>

### T-DELIVERY — Delivery and drain

**Dependencies:** T-WRITE, T-PROBE. **Action:** qualify embedded dispatch against approved mock then real sinks, current destination/version, retry, cancellation and history. **Acceptance:** maintenance/disable stops new claims and egress and strictly drains an already in-flight send before completion; independently reconcile ambiguous sends and prove no blind duplicate redrive; include zero-attempt delivery history. Issue a Prototype fixture receipt for mock-only scenarios and a separate full W-007 receipt after approved real-sink qualification; the fixture subset does not complete W-007. T-RETIRE-FIX can retire the mock independently. Source: [W-007 / #152](https://github.com/aRustyDev/status/issues/152).

<a id="t-heartbeat"></a>

### T-HEARTBEAT — Passive heartbeat

**Dependencies:** T-WRITE, T-PROBE. **Action:** provision separate passive heartbeat identity and credential lifecycle, freshness and replay checks. **Acceptance:** GET and POST, scoped admission, cross-monitor denial, stale/replayed denial, rotation and revoked credential denial pass; an ambiguous retry of the same event has exactly one effect, and expiry transitions to missed; machine draft intake is not used as a substitute. Source: [W-008 / #153](https://github.com/aRustyDev/status/issues/153).

<a id="t-history"></a>

### T-HISTORY — Retention and reporting

**Dependencies:** T-READ, T-PROBE. **Action:** reconcile current-configuration history, reporting and bounded retention in probe; protect pending jobs and deduplication horizons. **Acceptance:** full W-009 evidence covers interrupted retention and safe resumption, UTC cutoff boundaries, CSV reporting and unavailable Gatus behavior; fixtures prove retention preserves pending work and reporting reflects current configuration; issue a separate Prototype fixture receipt and a full W-009 receipt; the fixture subset does not complete W-009; age-based observation cleanup is not represented as paged until implemented. Source: [W-009 / #154](https://github.com/aRustyDev/status/issues/154).

<a id="t-vault"></a>

### T-VAULT — Vault initialization and rotation

**Dependencies:** T-BOOT, T-WRITE. **Action:** independently provision Vault verifier/key and scoped provider credentials. **Acceptance:** concurrent first use creates exactly one verifier and callers converge; rotation works and revoked/out-of-scope credentials fail. Original key is independently recoverable. Source: [operations](deja-worker-operations-api.md), [permissions](deja-cloudflare-permissions.md).

<a id="t-backup-fix"></a>

### T-BACKUP-FIX — Isolated launch fixture

**Dependencies:** T-BOOT, T-WRITE, T-VAULT. **Action:** exercise a synthetic Workflow launch and marker/audit reconciliation with isolated mocks. **Acceptance:** inject a lost launch reply before browser acceptance, retry the same actor/key, and reconcile exactly one fixture Workflow, marker and Operations audit, including initially uncertain outcome. Record fixture evidence separately from T-BACKUP actual-resource evidence; retire it through T-RETIRE-FIX without waiting for actual-resource qualification. Source: [backup](deja-worker-backup.md).

<a id="t-backup"></a>

### T-BACKUP — Backup and Workflow

**Dependencies:** T-BACKUP-FIX, T-BOOT, T-WRITE, T-VAULT. **Action:** use isolated export, private R2, Workflow and independently confirmed restore target; reconcile Workflow marker and Operations audit. **Acceptance:** lost launch reply and same actor/key retry resolve exactly one Workflow, marker and audit; actual-resource export/list/verify and isolated restore pass with source/target identity and original Vault verifier. Health alone is insufficient. Source: [Backup](deja-worker-backup.md).

<a id="t-fallback-fix"></a>

### T-FALLBACK-FIX — Isolated fallback fixture

**Dependencies:** T-SEC, T-READ, T-BOOT. **Action:** exercise synthetic protected snapshot and failure fixtures. **Acceptance:** independently demonstrate Access denial, preview bypass, eligible live/status failure and return to live with mock resources; label this fixture receipt separately from actual-resource qualification and retire through T-RETIRE-FIX. Source: [fallback](deja-worker-fallback.md).

<a id="t-fallback"></a>

### T-FALLBACK — Protected fallback

**Dependencies:** T-FALLBACK-FIX, T-SEC, T-READ, T-BOOT. **Action:** qualify private last-good snapshot, Access enforcement, preview bypass and eligible live/status failure and return-to-live. **Acceptance:** isolated mock then actual-resource tests prove unauthorized denial, protected snapshot and correct failover/recovery; rollback retains last-good snapshot. Source: [Fallback](deja-worker-fallback.md).

<a id="t-cas"></a>

### T-CAS — Optional private helper

**Dependencies:** T-PROBE, T-VAULT. **Action:** test mock provider first; fixture receipt covers only the mock and may be retired through T-RETIRE-FIX without real-provider qualification; qualify private binding, target confinement and current credential guard before any real enablement. **Acceptance:** a separate mock fixture receipt precedes any real-provider qualification receipt; private-only invocation, sanctioned derivation, credential revocation and sanitized failures pass; no raw sensitive body or secret in telemetry. Disable readiness and drain each external stage before retirement. Source: [CAS](deja-worker-cas.md).

<a id="t-authority"></a>

### T-AUTHORITY — Conditional cutover

**Dependencies:** T-WRITE, T-READ, T-PROBE, T-VAULT. **Action:** inventory every writer and administrative exception, define scoped caller grants and replacement APIs, fence writers, remove all non-authority runtime raw D1 bindings including CAS and read callers. **Acceptance:** confined replacements prove guard, audit, exact receipt, recovery and one writer per command family, with compatible rollback; shared D1 remains. Until then logical authority serves within the current shared-D1 composition. Source: [authority contract](deja-worker-authority.md).

<a id="t-relay"></a>

### T-RELAY — Optional publication relay

**Dependencies:** T-WRITE for atomic fixture; T-CONTRACT for Aethersprite only before external enablement. Fixture retirement uses T-RETIRE-FIX and does not require the optional external contract. **Action:** develop atomic outbox fixture, then qualify stable IDs, revisions, signing, ordering, retries, deduplication and independent durable consumer receipts. **Acceptance:** publication commits independently of delivery lag, duplicate/retry tests reconcile independently acknowledged events, and no external consumer is claimed qualified by fixture cleanup. Issue a separate atomic-fixture receipt and a bilateral external qualification receipt; relay is deferred through Prototype except atomic fixtures. Source: [flows](deja-data-flows.md).

<a id="t-machine"></a>

### T-MACHINE — Optional machine draft intake

**Dependencies:** T-WRITE, T-CONTRACT for identity and policy. **Action:** separately specify scoped identity, schema, custody and draft-only mutation; use isolated expanded-pilot experiment before any production enablement. **Acceptance:** denial, expiry, replay, draft isolation and versioned contract are demonstrated; baseline MVP remains disabled. Source: [flows](deja-data-flows.md).

<a id="t-contract"></a>

### T-CONTRACT — External integrations

**Dependencies:** T-SEC; independent Access remains available. **Action:** assign accepted producer and consumer owners, version, scope, candidate and evidence for each selected integration: MaPi issuer/audience, tenant mapping, rotation, expiry, revocation and outage; Melange principal/resource/action, version/freshness, denial and outage; Cygnus scoped credential versions, independent bootstrap, rotation, cache expiry and outage; Aethersprite schema, IDs, revisions, signing, independent receipts, ordering, deduplication and retries; Fulcrum assignment/outcome, scoped bucketing, single authority and safe outage fallback. **Acceptance:** each selected contract has bilateral owner acceptance and positive, negative, revocation and outage evidence; missing owners remain open gates for that integration, not blockers for independent Access. Source: [integration gates](deja-stage-reconciliation.md#feature-tracks-and-integration-gates).

<a id="t-platform-pilot"></a>

### T-PLATFORM-PILOT — Integrated staging journey

**Dependencies:** T-SEC, T-WRITE, T-RELAY, T-MACHINE, T-CONTRACT, and qualified platform participants and their accepted owners. This is a distinct staging gate; the standalone Deja MVP and independent Access recovery do not depend on it. **Action:** correlate a synthetic machine draft, human publication, reader view, alert and outbound delivery across ten capability areas: identity and authentication, authorization, proxy, API keys, federation, Vault, webhooks, flags, Alerts and Notifications. Exercise scoped keys and signed ingress, SAML/SCIM, credential rotation and a harmless Fulcrum exposure/outcome. Deja remains the incident writer. Alerts persists its escalation decision and a versioned delivery command; Notifications persists attempts and receipts and asynchronously publishes versioned outcomes back to Alerts for escalation and reconciliation. Use stable tenant, incident, event and delivery IDs, revisions, correlation and idempotency keys; independent subscribers acknowledge only after their durable effect. **Acceptance:** accepted producer/consumer owners and candidate-specific evidence cover tenant and role denial, deprovisioning and key/policy revocation windows, duplicate and out-of-order replay, lost acknowledgments, provider outage, retries/DLQ/redrive and ambiguous-send reconciliation, with alert acknowledgement and committed board reads available during channel failure. Rehearse rollback or roll-forward on newer-version state. Missing owners or evidence leave this gate open; it blocks first-consumer platform coverage and T-INCIDENT-HANDOFF, not the standalone MVP.

<a id="t-incident-handoff"></a>

### T-INCIDENT-HANDOFF — Transfer incident write ownership

**Dependencies:** T-PLATFORM-PILOT and accepted Deja and Incident Management owners, compatible versioned commands and publication events, and a tested migration and rollback plan. Development against recorded contracts may proceed before the pilot gate. **Action:** backfill pilot history including published, private and pending updates; verify revisions and projection catch-up, fence and drain the Deja incident writer, then route operator commands to Incident Management as sole writer. Deja retains board settings and a published-only projection; internal incident details stay private. **Acceptance:** prove exactly one authorized writer before, during and after transfer, compatible schema and version transitions, replay and out-of-order handling, and Deja catch-up after projection outage. Rehearse rollback against candidate-era state with compatible readers, reconciliation and writer fencing before any prior writer resumes; preserve published, private and pending updates without loss or duplicate effects. Ownership and production approval remain open.

<a id="t-preview"></a>

### T-PREVIEW — Optional isolated preview

**Dependencies:** T-BOOT, T-SEC. **Action:** provision a tagged variant and selector lease only where previews are used; verify selector, environment and commit, shared database coordination and production credential exclusion. **Acceptance:** routing isolation and protected denial pass; retirement revokes variant lease and credentials with readback without deleting the shared dispatcher. Source: [permissions](deja-cloudflare-permissions.md).

<a id="t-runtime"></a>

### T-RUNTIME — Optional runtime experiment

**Dependencies:** baseline behavior from relevant serving tasks and T-BOOT. **Action:** pre-agree owner and thresholds; compare interleaved JS baseline and bounded Rust/Wasm candidate with fixed synthetic workloads, local kernel and boundary harness and hosted whole-path metrics. Probe or authority full-Rust arms are feasibility only; compare backup streaming hash with host DigestStream. **Acceptance:** conformance of authorization, exact replay, guards, fencing, stream abort, Workflow and recovery precedes measured p95/p99, CPU, failures, throughput, memory, artifact size and rollback comparison with sample counts and uncertainty. Never send secrets or CAS bodies to kernels; keep JS unless a whole-path benefit meets agreed thresholds. This investigation is nonblocking unless an alternative runtime is selected. Source: [runtime qualification](deja-runtime-analysis.md#qualification-experiment).

<a id="t-observe"></a>

### T-OBSERVE — Flow observability

**Dependencies:** T-BOOT and the applicable serving flow's implementation or fixture; no dependency on full stage exit. **Action:** instrument every enabled human, observation, delivery, retention, backup, fallback and selected optional integration flow with bounded, access-controlled telemetry. Correlate the same operation across its enabled components using a non-secret identifier and record outcome, candidate/configuration version and latency for success and failure. **Acceptance:** stage-specific synthetic success and failure tests demonstrate cross-component correlation, useful outcome/version/latency and scoped access; inspect emitted logs/traces for exclusion of secrets, credentials, tokens, raw CAS bodies and sensitive request data. Record sampling, retention and any unobservable paths; telemetry is not proof that an external effect did not occur. Source: [data lifecycle](deja-data-flows.md), [permissions](deja-cloudflare-permissions.md).

<a id="t-hosted"></a>

### T-HOSTED — Full hosted acceptance

**Dependencies:** T-READ, T-WRITE, T-PROBE, T-DELIVERY, T-HEARTBEAT, T-HISTORY and T-OBSERVE for enabled flows; T-DNS and qualified scheduler operationally. **Action:** approve owners, workload and thresholds, endpoints, telemetry and retention; repeat Prototype maintenance, strict drain and Vault checks on hosted candidate. Test real session expiry, privacy, roles and simultaneous old/new browser tabs across forward and rollback, both APIs and hashed assets. **Acceptance:** all original W-010 scope including two real DNS slots and heartbeat passes with candidate-specific measurements; an explicitly narrowed pilot can proceed only with missing capability off and cannot claim W-010 or descendants. Source: [W-010 / #155](https://github.com/aRustyDev/status/issues/155), [hosted scenarios](deja-stage-forward.md#w-010-hosted-acceptance).

<a id="t-recover"></a>

### T-RECOVER — Primary-loss drill

**Dependencies:** T-DELIVERY, T-HISTORY, T-HOSTED, T-BACKUP. **Action:** independently confirm restore target, stop and drain writers and egress, restore with original Vault verifier, quarantine jobs/outboxes, and reconcile acknowledged late writes, receipts and uncertain external effects against independent evidence. **Acceptance:** re-open only after fences, reconciliation and approved measured recovery budget; proposed RPO 24h/RTO 4h require owner approval and measurement. Recover Access, configuration, keys and Gatus independently. Source: [W-011 / #156](https://github.com/aRustyDev/status/issues/156).

<a id="t-release"></a>

### T-RELEASE — Compatible forward/back/forward

**Dependencies:** T-HOSTED, T-RECOVER. **Action:** assign release and recovery owners, rehearse compatible schema/assets and API across forward/back/forward with stop criteria; fence new writer and drain claims before old writer is enabled. UI rollback alone never enables legacy writer. **Acceptance:** protected roles, old/new assets and newer state remain compatible and rollback verified; retire old assets only after approved rollback horizon. Source: [W-012 / #158](https://github.com/aRustyDev/status/issues/158).

<a id="t-parity"></a>

### T-PARITY — Remaining parity decision

**Dependencies:** T-DNS, T-HOSTED. **Action:** assess remaining Node parity with accepted decision owner and explicit deferments. **Acceptance:** decision cites measured candidate scope and does not infer parity from Workers capability or release completion. Source: [W-013 / #157](https://github.com/aRustyDev/status/issues/157); independent of T-RELEASE.

<a id="t-retire-fix"></a>

### T-RETIRE-FIX — Retire isolated synthetic fixtures

**Dependencies:** completion or cancellation of the particular isolated fixture, its cleanup owner and any independent mock-sink receipts needed to resolve its effects. **Action:** inventory and stop that fixture, drain and reconcile outstanding claims and mock events, revoke its credentials and leases, then delete only fixture-owned resources. For relay reconcile events against the independent mock consumer's receipts, not a future production consumer. **Acceptance:** per-fixture receipt identifies owner, resource IDs, completed reconciliation, revocation and scoped deletion readback, or approved retention and expiry. This task does not depend on a real sink, CAS provider, backup/fallback resource or Aethersprite contract; no external integration is implied by fixture retirement. Source: [lifecycle](deja-data-flows.md), [reconciliation](deja-stage-reconciliation.md#bootstrap-and-retirement).

<a id="t-retire"></a>

### T-RETIRE — Temporary work replacement and retirement

**Dependencies:** for an enabled real replacement, its relevant qualification; T-RELEASE only where old assets are involved. Synthetic fixtures can instead retire independently under T-RETIRE-FIX. **Action:** maintain inventory linking every temporary variant, mock, restore target, credential, lease and fixture to its owning task, replacement criterion and retention policy. Replace mock sinks only after T-DELIVERY, mock CAS after T-CAS, mock backup/fallback after T-BACKUP/T-FALLBACK, real relay only after T-RELAY's independent consumer acknowledgments, and preview variant after T-PREVIEW lease retirement. Isolated restore target deletion additionally requires recovery-owner authorization. **Acceptance:** a per-resource receipt records replacement, stop/drain/reconcile, revocation, deletion and scoped readback, or named retained copy and approved expiry. Preserve shared dispatcher and D1; provider/recipient disposal remains unproven without independent evidence.

## Historical issue receipt rule

For **every W-001–W-013**, the owning task must pin the issue acceptance criteria and revision used, enumerate each criterion in the qualification receipt, and link it to observable evidence from the actual candidate, environment and configuration. Include results, exclusions and evidence scope; cited scenarios in this document are highlights, not a substitute for the complete pinned criteria. Any missing, failed, untested or out-of-scope criterion yields a **subset receipt**, not full issue qualification. Preserve the captured historical status-plan issue index and acceptance criteria as the baseline, and record any authorized later issue-scope decision separately. Prior captures alone cannot qualify a new candidate. Full receipts must also satisfy the historical direct blockers listed below; a narrowed pilot cannot claim W-010, W-011 or W-012.

| Pinned issue | Task owning full criterion-to-evidence mapping |
| --- | --- |
| [W-001 / #146](https://github.com/aRustyDev/status/issues/146) | [T-WIRE](#t-wire) |
| [W-002 / #147](https://github.com/aRustyDev/status/issues/147) | [T-CAPACITY](#t-capacity) |
| [W-003 / #148](https://github.com/aRustyDev/status/issues/148) | [T-DNS](#t-dns) |
| [W-004 / #149](https://github.com/aRustyDev/status/issues/149) | [T-READ](#t-read) |
| [W-005 / #150](https://github.com/aRustyDev/status/issues/150) | [T-WRITE](#t-write) |
| [W-006 / #151](https://github.com/aRustyDev/status/issues/151) | [T-PROBE](#t-probe) |
| [W-007 / #152](https://github.com/aRustyDev/status/issues/152) | [T-DELIVERY](#t-delivery) |
| [W-008 / #153](https://github.com/aRustyDev/status/issues/153) | [T-HEARTBEAT](#t-heartbeat) |
| [W-009 / #154](https://github.com/aRustyDev/status/issues/154) | [T-HISTORY](#t-history) |
| [W-010 / #155](https://github.com/aRustyDev/status/issues/155) | [T-HOSTED](#t-hosted) |
| [W-011 / #156](https://github.com/aRustyDev/status/issues/156) | [T-RECOVER](#t-recover) |
| [W-012 / #158](https://github.com/aRustyDev/status/issues/158) | [T-RELEASE](#t-release) |
| [W-013 / #157](https://github.com/aRustyDev/status/issues/157) | [T-PARITY](#t-parity) |

## Worker and stage coverage

Each cell names the serving component or deferred state and links to the independently verifiable tasks above. Stage evidence includes [T-BOOT](#t-boot), [T-OBSERVE](#t-observe) for each enabled flow, and the cleanup contract for every cell. Prototype fixture receipts and actual-resource qualification receipts are distinct. Optional entries gate only their enablement. Production applies [T-RECOVER](#t-recover) and [T-RELEASE](#t-release) to the qualified release, with [T-PARITY](#t-parity) separate.

| Worker or role | PoC | Prototype | MVP | Production |
| --- | --- | --- | --- | --- |
| [Gateway](deja-worker-gateway.md) | Serves protected slice: [T-POC](#t-poc) | Serves fixtures: [T-SEC](#t-sec) | Hosted roles and expiry: [T-HOSTED](#t-hosted) | Qualified route: [T-RELEASE](#t-release) |
| [Reader UI](deja-worker-reader-ui.md) | Serves synthetic board: [T-POC](#t-poc) | Paging/detail/poll: [T-READ](#t-read) | Hosted privacy/assets: [T-HOSTED](#t-hosted) | Qualified assets: [T-RELEASE](#t-release) |
| [Admin UI](deja-worker-admin-ui.md) | Serves operator draft/publish: [T-POC](#t-poc) | Native/BSP and maintenance: [T-WRITE](#t-write) | Hosted draft recovery/session: [T-HOSTED](#t-hosted) | Qualified assets: [T-RELEASE](#t-release) |
| [Status API](deja-worker-status-api.md) | Serves causal published projection: [T-POC](#t-poc) | Serves reader fixtures: [T-READ](#t-read) | Hosted compatible reads: [T-HOSTED](#t-hosted) | Qualified projection: [T-RELEASE](#t-release); conditional [T-AUTHORITY](#t-authority) |
| [Operations API](deja-worker-operations-api.md) | Serves guarded human commands: [T-POC](#t-poc) | Serves compound editor, maintenance, Vault and launch fixtures: [T-WRITE](#t-write), [T-VAULT](#t-vault), [T-BACKUP-FIX](#t-backup-fix) | Hosted commands: [T-HOSTED](#t-hosted); enabled recovery/delivery require [T-BACKUP](#t-backup), [T-DELIVERY](#t-delivery) | Qualified commands and receipt reconciliation: [T-RECOVER](#t-recover), [T-RELEASE](#t-release) |
| [Monitoring API](deja-worker-monitoring-api.md) | Present possible, disabled: [T-BOOT](#t-boot) | Serves isolated endpoint/diagnostic fixtures: [T-PROBE](#t-probe) | Serves individually qualified checks: [T-PROBE](#t-probe), [T-HOSTED](#t-hosted) | Qualified monitoring: [T-RELEASE](#t-release) |
| [Probe](deja-worker-probe.md) | Present possible, schedules/egress disabled: [T-BOOT](#t-boot) | Serves isolated observations: [T-PROBE](#t-probe) | Qualified checks only: [T-PROBE](#t-probe); DNS [T-DNS](#t-dns), heartbeat [T-HEARTBEAT](#t-heartbeat) | Qualified schedules: [T-RECOVER](#t-recover), [T-RELEASE](#t-release) |
| Dispatch | Embedded in probe, disabled: [T-BOOT](#t-boot) | Probe serves mock sinks: [T-DELIVERY](#t-delivery) | Probe or authority serves only qualified delivery: [T-DELIVERY](#t-delivery) | Same or separately deployed only after qualification: [T-DELIVERY](#t-delivery), [T-RELEASE](#t-release) |
| Retention | Embedded in probe, disabled: [T-BOOT](#t-boot) | Probe serves isolated fixtures: [T-HISTORY](#t-history) | Probe or authority serves qualified retention: [T-HISTORY](#t-history) | Same or separately deployed only after qualification: [T-HISTORY](#t-history), [T-RELEASE](#t-release) |
| [Backup Worker and embedded Workflow](deja-worker-backup.md) | May exist, disabled: [T-BOOT](#t-boot) | Backup serves isolated fixture: [T-BACKUP-FIX](#t-backup-fix) | Backup serves qualified actual resources: [T-BACKUP](#t-backup) | Backup/Workflow serve recovery: [T-RECOVER](#t-recover) |
| [Fallback](deja-worker-fallback.md) | May exist, disabled or unused: [T-BOOT](#t-boot) | Serves isolated protected fixture: [T-FALLBACK-FIX](#t-fallback-fix) | Serves only after actual-resource qualification: [T-FALLBACK](#t-fallback) | Serves qualified fallback: [T-FALLBACK](#t-fallback), [T-RELEASE](#t-release) |
| [CAS](deja-worker-cas.md) | Deferred; no serving component: [T-BOOT](#t-boot) | Optional mock helper serves fixture: [T-CAS](#t-cas) | Optional private helper after qualification: [T-CAS](#t-cas) | Optional qualified helper: [T-CAS](#t-cas), [T-RELEASE](#t-release) |
| [Authority](deja-worker-authority.md) | Logical boundary embedded over shared D1 serves commands: [T-POC](#t-poc) | Same; guarded fixtures: [T-WRITE](#t-write) | Same unless private service qualifies: [T-AUTHORITY](#t-authority) | Same or qualified private service: [T-AUTHORITY](#t-authority), [T-RECOVER](#t-recover) |
| Relay | Deferred; no serving component: [T-BOOT](#t-boot) | Deferred except atomic fixture in operations/authority: [T-RELAY](#t-relay) | Optional authority-embedded or separately qualified relay: [T-RELAY](#t-relay) | Optional qualified relay: [T-RELAY](#t-relay), [T-RECOVER](#t-recover) |
| Machine intake | Deferred; no serving component: [T-BOOT](#t-boot) | Deferred; no serving component: [T-BOOT](#t-boot) | Disabled baseline; optional isolated adapter experiment: [T-MACHINE](#t-machine) | Conditional qualified adapter: [T-MACHINE](#t-machine) |
| Preview dispatcher | Optional isolated auxiliary serves variants: [T-PREVIEW](#t-preview) | Optional isolated auxiliary: [T-PREVIEW](#t-preview) | Optional isolated auxiliary: [T-PREVIEW](#t-preview) | Optional auxiliary where previews operate: [T-PREVIEW](#t-preview) |
| Standalone legacy | Fenced alternate writer: [T-BOOT](#t-boot) | Fenced alternate: [T-BOOT](#t-boot) | Fenced compatible alternate: [T-HOSTED](#t-hosted) | Fenced alternate if retained: [T-RELEASE](#t-release) |

## Stage exit and evidence order

**PoC exit:** [T-BOOT](#t-boot), [T-SEC](#t-sec), [T-POC](#t-poc) and [T-OBSERVE](#t-observe) produce distinct local and hosted synthetic receipts. Background roles remain disabled; [T-RETIRE-FIX](#t-retire-fix) retires completed PoC fixtures. No full W-001, W-004 or W-005 receipt is implied.

**Prototype exit:** [T-WIRE](#t-wire), full [T-READ](#t-read) and [T-WRITE](#t-write), [T-CAPACITY](#t-capacity), [T-PROBE](#t-probe), [T-VAULT](#t-vault), isolated [T-DELIVERY](#t-delivery) and [T-HISTORY](#t-history) retention fixture receipts, [T-BACKUP-FIX](#t-backup-fix) and [T-FALLBACK-FIX](#t-fallback-fix), plus [T-OBSERVE](#t-observe) for fixture flows produce stage-scoped receipts. The delivery fixture is a subset of W-007, not its full qualification. Verify the same committed maintenance window in reader and probe, strict in-flight drain and launch ambiguity. Local JWT evidence does not establish hosted Access. Retire fixtures independently through [T-RETIRE-FIX](#t-retire-fix); actual-resource backup or fallback is not a Prototype prerequisite.

**MVP exit:** record scope, accepted owners, candidate, workload and [T-OBSERVE](#t-observe) evidence. Enable each actual capability only after its own qualification; [T-BACKUP](#t-backup) and [T-FALLBACK](#t-fallback) have separate actual-resource receipts. Full W-010 requires [T-HOSTED](#t-hosted) and all its dependencies; a narrowed pilot leaves it unmet and excludes unqualified capabilities. Retire temporary fixtures via [T-RETIRE-FIX](#t-retire-fix), and real replacements via [T-RETIRE](#t-retire).

**Production exit:** [T-RECOVER](#t-recover) and [T-RELEASE](#t-release), qualified enabled-flow [T-OBSERVE](#t-observe), have explicit receipts. [T-PARITY](#t-parity) is a separate decision and is not required for W-012 release. [T-RUNTIME](#t-runtime) and unselected external contracts are nonblocking investigations. Recovery copies and rollback assets may be retained and retired later under their approved policy.

The original direct issue edges remain W-001 → W-002/W-003/W-004/W-005; W-002 → W-006; W-005 and W-006 → W-007/W-008; W-004 and W-006 → W-009; W-004 through W-009 → W-010; W-007/W-009/W-010 → W-011; W-010/W-011 → W-012; W-003/W-010 → W-013. Task dependencies add practical bootstrap and contract prerequisites without changing those historical edges. Fixture work may precede its full issue qualification; no task claims evidence from a caller or consumer that has not been built.

<!-- OBS-v1 -->
## Worker observability acceptance

For each applicable task, add the matching role check after working behavior and before refinement. Include independent evidence of success, fault, recovery, signal safety and cleanup. A failed observation holds the affected path. See [Deja OBS-v1](deja-observability.md#task-observe).
