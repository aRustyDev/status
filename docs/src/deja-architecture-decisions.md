# Deja architecture decision register

The [roadmap](deja-implementation-roadmap.md), [tasks](deja-worker-tasks.md) and [Worker specifications](deja-workers.md) contain the stage and task detail. All new decisions below are drafts, not approvals or deployment claims. Owners are open until they accept responsibility. Progression reviews do not constitute product approval. The [reconciliation](deja-stage-reconciliation.md) and [historical receipt rule](deja-worker-tasks.md#historical-issue-receipt-rule) govern evidence. The digest-indexed historical status-plan snapshot identified in the [system design](deja-microservices.md) is historical evidence, not approval.

## Inherited scope

The [November 23 UI and cutover plan](https://github.com/aRustyDev/status/blob/01f3f86/.agents/plans/2026-11-23-better-status-page-cloudflare-ui.md) records UI and staging cutover decisions and checks at its own scope, including Access, roles, approved destinations, Gatus ownership and feature gates. It does not approve this decomposition or a later release. The [November 26 reusable previews plan](https://github.com/aRustyDev/status/blob/01f3f86/.agents/plans/2026-11-26-reusable-branch-previews.md) proposes a package with a two-consumer release gate, preserving selector compatibility and environment-specific database policy. It does not establish that reusable v1 shipped or approve Deja production. See [current preview policy](branch-previews.md). Changes to those scopes require their owners.

## Inventory

| Decision | Status | Main tasks |
| --- | --- | --- |
| [D-01 Wire and publication](#d-01) | Proposed | T-WIRE, T-READ, T-WRITE |
| [D-02 Authority](#d-02) | Conditional cutover | T-AUTHORITY |
| [D-03 Access and platform](#d-03) | Open | T-SEC, T-MACHINE, T-RELAY |
| [D-04 Runners](#d-04) | Proposed; DNS/CAS conditional | T-PROBE, T-DNS, T-CAS |
| [D-05 Delivery and retention](#d-05) | Proposed | T-DELIVERY, T-HISTORY |
| [D-06 Relay](#d-06) | Conditional | T-RELAY |
| [D-07 Machine intake](#d-07) | Conditional | T-MACHINE |
| [D-08 Recovery](#d-08) | Proposed; objectives open | T-VAULT, T-BACKUP, T-RECOVER |
| [D-09 Fallback](#d-09) | Proposed | T-FALLBACK |
| [D-10 Bootstrap and previews](#d-10) | Proposed | T-BOOT, T-PREVIEW, T-RETIRE |
| [D-11 Runtime](#d-11) | Proposed | T-RUNTIME |
| [D-12 Release and parity](#d-12) | Proposed | T-HOSTED, T-RELEASE, T-PARITY |

<a id="d-01"></a>
## D-01 — Wire compatibility and causal publication

**Status:** Proposed; existing receipt compatibility remains required. **Context:** Native and BSP clients require compatible projections, aliases and guarded writes. Existing receipt identity includes method, path, query and raw body bytes. Drafts remain invisible. **Alternatives:** replace contracts together, normalize payloads immediately, or use eventual replica reads. **Recommendation:** retain both contracts and authorized raw-byte replay; use primary or qualified causal reads. Only visible BSP create or explicit human publish creates a proposed event atomically with its guarded mutation, audit and receipt. Canonical encoding requires a separately versioned migration and rollback contract. **Consequences:** compatibility adds cost; failed guards have no effects. **Evidence and owners:** PoC and Prototype T-WIRE, T-READ and T-WRITE need both clients, replay, lost reply, stale and causal-read receipts. Contract, product and data owners open. **Dependencies:** D-02; D-06 consumes publication. Sources: [flows](deja-worker-flows.md), [write task](deja-worker-tasks.md#t-write).

<a id="d-02"></a>
## D-02 — Shared D1 and conditional private authority

**Status:** Shared-D1 baseline proposed; private authority cutover conditional. **Context:** several Workers and administrative processes write D1. A binding alone cannot confine raw D1 or authorize tenants. **Alternatives:** database per service now, leave all writers direct, or private typed authority. **Recommendation:** embed logical authority initially; cut over command families only after runtime raw bindings are removed, typed reads and caller entrypoints are enforced, and writers drained and fenced. Separately control migrations, synchronization and restore exceptions. Physical executor relocation is a separate open decision. **Consequences:** shared storage retains coordination burden; confinement adds contracts and cutover complexity. **Evidence and owners:** T-AUTHORITY needs writer inventory, denial tests, shadow comparisons, receipts and rollback checks before enablement. Data, security and operations owners open. **Dependencies:** D-01 and D-03. Sources: [authority](deja-worker-authority.md), [seams](deja-service-seams.md).

<a id="d-03"></a>
## D-03 — Independent Access and platform contracts

**Status:** Open; fail-closed boundary proposed. **Context:** Access admission and service bindings do not replace application authorization. Platform integrations need independent contracts. **Alternatives:** trust asserted roles, rely solely on platform policy, or retain independent Deja checks. **Recommendation:** verify identity, issuer, audience, tenant, resource and current policy independently; deny unavailable policy and preserve independent recovery access. **Consequences:** policy outages deny operations; integrations need versioning and revocation. **Evidence and owners:** T-SEC and selected integrations need hosted positive, negative, expiry, revocation and cross-tenant tests. Deja security owner is open; contract owners for MaPi, Melange, Cygnus, Aethersprite and Fulcrum each remain open and must accept their respective producer/consumer scopes. **Dependencies:** D-02; D-06 and D-07 depend on this decision. Sources: [permissions](deja-cloudflare-permissions.md), [reconciliation](deja-stage-reconciliation.md).

<a id="d-04"></a>
## D-04 — Approved runners and observations

**Status:** Proposed; DNS and CAS conditional on individual qualification. **Context:** probes can outlive configuration changes and cannot approve destinations. **Alternatives:** arbitrary egress, unfenced results, or scoped approved runners. **Recommendation:** retain approved destinations, schedule and execute in probe, and fence acceptance by version, fingerprint, slot, enabled state and credential. Manual tests remain diagnostic. Qualify DNS, heartbeat and CAS independently; authority mediates mutation after D-02 cutover. **Consequences:** late work can be discarded; strict suppression requires draining in-flight egress. **Evidence and owners:** Prototype T-PROBE and capacity; hosted T-DNS needs two real slots and scheduler qualification; T-CAS needs scoped credential and denial tests. Monitoring and egress owners open. **Dependencies:** D-02 and D-03. Sources: [probe](deja-worker-probe.md), [reconciliation](deja-stage-reconciliation.md).

<a id="d-05"></a>
## D-05 — Delivery and retention

**Status:** Proposed. **Context:** D1 and external recipients cannot commit atomically, and restored jobs can repeat effects. **Alternatives:** blind retries, discard all ambiguous outcomes, or reconcile uncertain effects. **Recommendation:** use stable IDs and receiver deduplication for qualified webhook retries; do not blindly replay ambiguous email or direct tests; drain egress for strict suppression and protect pending jobs and deduplication horizons during pruning. **Consequences:** uncertainty needs operator reconciliation; retention consumes storage. **Evidence and owners:** mock Prototype and separately qualified real-sink T-DELIVERY; T-HISTORY cutoff, interrupted pruning and pending-job tests. Delivery, recipient and retention owners open. **Dependencies:** D-04 and D-08. Sources: [flows](deja-worker-flows.md), [delivery task](deja-worker-tasks.md#t-delivery).

<a id="d-06"></a>
## D-06 — Optional publication relay

**Status:** Conditional; deferred through Prototype except atomic fixtures. **Context:** consumers need durable notification without making publication depend on delivery. **Alternatives:** synchronous webhook, polling, or transactional outbox and independently retried relay. **Recommendation:** if selected, atomically record immutable versioned events with publication, then claim and settle with stable IDs, independent acknowledgments, deduplication and explicit ordering. **Consequences:** backlog and consumer reconciliation become operational obligations; publication survives relay failure. **Evidence and owners:** T-RELAY needs agreed schema, signing, receiver owner, replay, lost-ack and retention tests. Deja and Aethersprite webhook owners open. **Dependencies:** D-01, D-02, D-03 and D-05. Sources: [reconciliation](deja-stage-reconciliation.md), [relay task](deja-worker-tasks.md#t-relay).

<a id="d-07"></a>
## D-07 — Machine draft-only intake

**Status:** Conditional; disabled in baseline MVP, isolated expanded-pilot experiment only; production requires its own contract. **Context:** no deployed machine draft route exists and heartbeat is separate. **Alternatives:** machine publish, no integration, or scoped draft-only adapter. **Recommendation:** permit only authenticated tenant/resource-scoped draft commands with stable idempotency and fail-closed policy; humans retain publication. **Consequences:** human review remains necessary; issuer and lifecycle need operation. **Evidence and owners:** T-MACHINE needs accepted issuer, audience, mapping, revocation, cross-tenant denial, stale and replay tests. Deja and machine producer owners open. **Dependencies:** D-01 and D-03. Sources: [machine task](deja-worker-tasks.md#t-machine), [flows](deja-worker-flows.md).

<a id="d-08"></a>
## D-08 — Vault, backup and primary-loss recovery

**Status:** Proposed; RPO ≤24h and RTO ≤4h are open owner decisions, not commitments. **Context:** D1 exports contain Vault ciphertext and verifier; the original key, external Access, provider secrets, configuration and Gatus are separately managed. Restored pending work may repeat external effects. **Alternatives:** restore and resume immediately, rebuild, or fenced restore with reconciliation. **Recommendation:** independently confirm target, fence writers and egress, verify the original key against the restored verifier, quarantine work and reconcile independent receipts before reopening. **Consequences:** recovery depends on external custody and may exceed proposed budgets. **Evidence and owners:** Prototype T-VAULT and T-BACKUP-FIX; actual T-BACKUP and production T-RECOVER need lost-launch, primary-loss, restore and measured objective evidence. Recovery, key custody and service owners open. **Dependencies:** D-02 and D-05. Sources: [backup](deja-worker-backup.md), [recovery task](deja-worker-tasks.md#t-recover).

<a id="d-09"></a>
## D-09 — Protected fallback

**Status:** Proposed. **Context:** snapshots and D1 audit cannot commit atomically, and preview selection must not reveal the shared snapshot. **Alternatives:** public static fallback, no fallback, or Access-protected last-good snapshot. **Recommendation:** retain Access validation, preview bypass and last-good preservation; qualify any immutable generation/pointer scheme separately. **Consequences:** stale content is possible; partial failures need reconciliation. **Evidence and owners:** T-FALLBACK-FIX fixtures and independently qualified T-FALLBACK test denial, ordering, last-good and recovery. Security and recovery owners open. **Dependencies:** D-03 and D-08. Sources: [fallback](deja-worker-fallback.md), [flows](deja-worker-flows.md).

<a id="d-10"></a>
## D-10 — Bootstrap, grants, previews and disposal

**Status:** Proposed; individual provider permissions and owner approvals open. **Context:** stage creation and teardown span control-plane grants, runtime bindings, shared environments and external custody. **Alternatives:** provider-operated provisioning, undocumented manual setup, or reproducible self-service with bounded grants. **Recommendation:** inventory resources and grants, establish independent access and scoped secrets, keep egress disabled until smoke tests pass, and verify retirement of owned resources with readback. Preserve existing branch preview environment and selector rules. **Consequences:** quota, provider capabilities and disposal uncertainty constrain self-service; shared data requires coordination. **Evidence and owners:** T-BOOT second-operator recreation, T-PREVIEW compatibility and T-RETIRE cleanup with retained recovery policy and residual uncertainty. Platform, access, resource and cleanup owners open. **Dependencies:** D-03 and D-08. Sources: [permissions](deja-cloudflare-permissions.md), [previews](branch-previews.md), [cleanup contract](deja-worker-tasks.md).

<a id="d-11"></a>
## D-11 — JavaScript versus Rust/Wasm

**Status:** Proposed JavaScript baseline; Rust/Wasm conditional experiment. **Context:** runtime cost and deployment complexity are unmeasured for the complete path. **Alternatives:** mandate Rust/Wasm, retain JavaScript, or adopt selectively after evidence. **Recommendation:** retain JS unless matched whole-path measurements and functional parity meet owner-approved thresholds. **Consequences:** experimentation costs time; dual runtimes complicate operation. **Evidence and owners:** optional T-RUNTIME compares CPU, latency, size, build and operations on equivalent workloads; runtime and performance owners and thresholds open. No release dependency unless selected. **Dependencies:** D-04 for representative workloads. Source: [runtime analysis](deja-runtime-analysis.md).

<a id="d-12"></a>
## D-12 — Release scope and independent parity

**Status:** Proposed; release and parity decisions require separate owners. **Context:** historical W-012 and W-013 have different direct dependencies; Workers capability does not establish Node parity. **Alternatives:** block release on all parity, claim parity from release, or qualify release and decide remaining parity independently. **Recommendation:** W-012 follows W-010 and W-011 with compatible forward/back/forward rehearsal; W-013 follows W-003 and W-010 and records remaining scope and deferments independently. **Consequences:** a qualified Workers release can retain documented parity gaps. **Evidence and owners:** T-HOSTED, T-RECOVER and T-RELEASE receipts for production; separate T-PARITY decision when made. Product, release and parity owners open. **Dependencies:** D-01, D-08 and D-10. Sources: [roadmap](deja-implementation-roadmap.md), [historical edges](deja-stage-backward.md).
