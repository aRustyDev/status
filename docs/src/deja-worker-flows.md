# Deja Worker architecture, contracts and flows

Phase 4 review accepted revision `3fdf5981e8a617771423f1fcbbcac811dd89da4d` for progression; later changes require their own review and no product approval is implied. Read the [Worker index](deja-workers.md), [seam inventory](deja-service-seams.md) and [system design](deja-microservices.md). Each diagram includes its Mermaid source and can be opened at full size. All target interfaces and platform integrations below are proposed. Existing source is pinned at [Deja revision 37165ea](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d).

See the [data lifecycle inventory](deja-data-flows.md) and [Cloudflare permissions inventory](deja-cloudflare-permissions.md).

## Physical architecture and confinement

Today the gateway calls UI and API Workers; operations, monitoring, status and probe can write the same D1. CAS holds a write-capable D1 binding even though its inspected path reads. Standalone legacy can also write when deployed; migrations, catalog synchronization and restore are administrative writers. The target confines runtime writes to a conditional authority only after every other raw D1 binding is removed. Scoped board, monitor and credential projections are distinct private interfaces, not unrestricted database reads.

[![Current Worker architecture and shared D1 writers](/deja-diagrams/current-physical-architecture.png)](/deja-diagrams/current-physical-architecture.png)

```mermaid
flowchart LR
  H[Human] --> F[Access fallback] --> G[Gateway]
  G --> U[Reader and admin UI]
  G --> S[Status API]
  G --> O[Operations API]
  G --> M[Monitoring API]
  M --> P[Probe and optional CAS]
  S & O & M & P --> D[(Shared D1: current)]
  C[CAS helper: read path] --> D
  P --> C
  L[Standalone legacy: alternate deployment] --> D
  X[Administrative migration, catalog sync, restore] --> D
  O --> B[Private backup Workflow] --> R[(Private R2)]
  O --> R
  F -->|eligible live navigation failure| R
```

[![Proposed Worker architecture with scoped entrypoints and a conditional authority](/deja-diagrams/target-physical-architecture.png)](/deja-diagrams/target-physical-architecture.png)

```mermaid
flowchart LR
  F[Fallback Worker] --> G[Gateway]
  F -->|protected fallback| R[(Private R2 snapshot)]
  G --> S[Status API]
  G --> O[Operations API]
  G --> M[Monitoring API]
  M --> P[Probe]
  P --> CAS[CAS helper]
  S --> SE[Status scoped entrypoint]
  S --> IE[Identity upsert entrypoint]
  L[Proposed publication relay] --> LE[Relay scoped entrypoint]
  O --> OE[Operations scoped entrypoint]
  M --> ME[Monitoring scoped entrypoint]
  P --> PE[Probe scoped entrypoint]
  CAS --> CE[CAS read-only entrypoint]
  SE --> Q[Status board projection]
  Q --> A[Conditional private authority]
  OE & ME & PE & CE & IE & LE --> A
  A --> D[(D1)]
  X[Drained administrative migration, sync, restore] --> D
```

In the target, the Status API reaches both the scoped board projection and the identity-upsert entrypoint. The proposed relay reaches its own scoped entrypoint for publication claims and settlement. The publication sequence distinguishes the Status API, projection and authority; its D1 projection path is target behavior, not a claim about the current physical deployment.

The proposed command stems `identity`, `domain-command`, `observation`, `dispatch` and `publication-relay`, and read stems `board-projection`, `monitor-projection` and `credential-current` are labels for unagreed contracts, not existing routes. Per-role named entrypoints restrict the available operations; the authority independently authenticates and authorizes the end user, with audience, resource scope, schema compatibility, version and redaction. Never expose generic SQL or Vault plaintext via projections. Authorized commands need explicit denial, conflict, unavailable and retry behavior; same-key same-hash replay returns a receipt where supported, and conflicting use rejects. Identity upserts from all human APIs and gateway auth/me must migrate. Administrative writers require explicit stop, drain and target verification.

## Overall operation map

| Flow | Entry → authority → outcome | Failure and ownership |
| --- | --- | --- |
| Reader | Access → fallback → gateway → status → D1 projection | Deny invalid identity; eligible navigation failure may serve protected last-good snapshot. Drafts stay private. |
| Publish | Authorized operator or admin → operations → D1 mutation/audit/receipt and proposed event → reader/relay | Deny viewers; guard all side effects; delivery failure cannot undo publication. |
| Machine draft | Proposed scoped machine caller → gateway adapter → authority → draft | Machine identity and tenant mapping are undecided; deny cross-tenant and unavailable policy. No route exists today. |
| Maintenance | Authorized operator or admin → operations → guarded D1 command → probe/dispatch suppression | Drain egress for strict suppression; an in-flight request cannot be recalled. |
| Monitor | Gateway → monitoring → manual probe → diagnostic only; scheduled probe → approved destination → fenced observation | Gatus owns synchronized monitors; unapproved, changed or stale targets fail closed. |
| Delivery | Observation transaction → notification/action outbox → probe dispatch → approved provider | Webhook retries require receiver deduplication; email and actions have uncertain outcomes. |
| Retention | Scheduled probe → age-based native cleanup and bounded terminal-job pruning | Page size for native cleanup is proposed; do not discard receipts inside replay/restore horizon. |
| Backup/restore | Admin → operations → private backup Workflow → R2; operator restores isolated D1 | D1 and R2/audit are not atomic; fence all writers and egress, quarantine restored work. |
| Snapshot/Vault | Operations → D1 projection → conditional R2 snapshot; Vault key resolves scoped secrets | Preserve last-good snapshot; never log keys, plaintext, signed URLs or response bodies. |

## Reader, publish and machine sequence

[![Sequence of human or machine draft, publication and authenticated board read](/deja-diagrams/reader-publish-machine-sequence.png)](/deja-diagrams/reader-publish-machine-sequence.png)

```mermaid
sequenceDiagram
  participant H as Human or draft-only machine
  participant G as Gateway
  participant O as Operations / authority
  participant D as D1
  participant R as Reader
  participant S as Status API
  participant Q as Scoped board projection
  participant A as Conditional authority
  H->>G: Human draft, visible create or publish, machine draft only
  G->>O: Role / resource authorized request
  O->>D: Guarded mutation, audit, receipt, event only for visible create or human publish
  D-->>O: Commit or conflict
  O-->>H: Result or existing receipt
  R->>G: Authenticated board read
  G->>S: Authorized board read
  S->>Q: Scoped board read
  Q->>A: Authorized projection request
  A->>D: Current projection / causal read
```

A machine command remains proposed and must authenticate independently of browser Origin. Visible BSP creation (`draft=false`) and explicit publish each atomically create their proposed event with version, applicable numeric alias, audit and receipt. Zero affected rows produce none. An exact replay returns the prior receipt and creates no second event. A lost commit reply is resolved through the receipt. Read from primary or use a causally propagated D1 bookmark; replica behavior requires qualification.

[![Command validation, transaction, publication outbox and consumer deduplication](/deja-diagrams/publication-outbox.png)](/deja-diagrams/publication-outbox.png)

```mermaid
flowchart LR
  A[Command] --> V{Identity, role, version valid?}
  V -->|no| E[Generic denial or conflict]
  V -->|yes| T[Atomic guarded D1 batch]
  T --> R[Receipt and committed projection]
  T --> O[Proposed durable publication outbox]
  O --> L[Retrying relay] --> C[Consumer deduplicates stable event ID and revision]
```

The outbox is new; polling is the initial proposal. Relay claims and settlements must survive lost acknowledgements and consumers must deduplicate and prevent older revisions reverting newer state. Retain receipts and tombstones for replay and restore horizons. Queue delivery is at least once and not ordered; K2 scope, availability and lifecycle remain unqualified. See [publication transport comparison](deja-microservices.md).

## Maintenance, monitor, CAS, delivery and retention

[![Maintenance, monitor test, scheduled checks and delivery sequence](/deja-diagrams/monitor-delivery-sequence.png)](/deja-diagrams/monitor-delivery-sequence.png)

```mermaid
sequenceDiagram
  participant A as Administrator
  participant O as Operations
  participant M as Monitoring
  participant P as Probe / optional CAS
  participant D as D1
  participant T as Approved target / provider
  A->>O: Save maintenance or monitor editor
  O->>D: Guarded compound change, audit, receipt
  A->>M: Test check
  M->>P: Private test request
  P->>T: Approved, scoped request
  P-->>M: Diagnostic result only, no persistence or dispatch
  Note over P,D: Separately, scheduled runChecks executes due checks
  P->>T: Scheduled approved check
  P->>D: Fenced observation and transition jobs
  P->>D: Claim eligible delivery
  P->>T: Send after current configuration checks
  P->>D: Settle result and prune eligible history
```

Maintenance and configuration checks gate dispatch; strict suppression requires stopping and draining already running egress. Native endpoint registry fingerprint, enabled state, observation slot, versions and current credential must match at acceptance. CAS receives a scoped credential snapshot; its current raw D1 access is not confined. Probe transaction atomically accepts observation, updates current state and enqueues enabled transitions. Webhook retries use a stable idempotency key and receiver deduplication; email is at most once and an ambiguous send is not replayed blindly. Direct operations channel tests are synchronous external calls with best-effort history and must be fenced separately from queued delivery. Existing native 14-day cleanup is a single age-based DELETE; terminal delivery records are pruned in bounded batches. See [notifications](cloudflare-notifications.md), [actions](cloudflare-actions.md), [deployment](cloudflare-deployment.md), and [Vault](cloudflare-vault-runtime.md).

## Backup, restore, fallback and Vault sequence

[![Restore sequence from draining writers through verified release](/deja-diagrams/restore-sequence.png)](/deja-diagrams/restore-sequence.png)

```mermaid
flowchart LR
  A[Operator] --> D[Disable and drain all writers, schedules, tests and egress]
  D --> I[Verify isolated restore target]
  I --> R[Restore D1 export]
  R --> Q[Quarantine restored outboxes and jobs]
  Q --> C[Reconcile receipts, endpoints, Access, credentials and Vault verifier]
  C --> V[Validate synthetic read and command]
  V --> E[Explicitly release verified work and schedules]
```

[![Backup, audit, snapshot and protected fallback sequence](/deja-diagrams/backup-fallback-sequence.png)](/deja-diagrams/backup-fallback-sequence.png)

```mermaid
sequenceDiagram
  participant A as Administrator
  participant O as Operations
  participant B as Backup Worker and Workflow
  participant D as D1 audit
  participant R as Private R2
  participant F as Fallback
  A->>O: Request export
  O->>B: Start or reuse workflow and write marker
  B-->>O: Private 202 with id
  O->>D: Await backup audit
  D-->>O: Audit result
  O-->>A: 202 only after audit succeeds
  B->>R: Asynchronously store export and manifest
  O->>R: Conditional ETag snapshot put
  F->>R: Read current snapshot after eligible live failure
  F-->>A: Protected last-good copy
```

If audit fails after private 202, the browser may see failure although the Workflow has launched. Retry the same actor and idempotency key; reconcile Workflow, marker and audit. The backup download checks manifest and size; verification hashes the stream. Neither checksum protects against malicious replacement of both manifest and object. D1 exports include Vault ciphertext and its verifier; they omit the external Vault key, provider secrets, external Access and configuration, and Gatus data. Reconcile nontransactional audit, workflow and R2 outcomes. Restored pending jobs can repeat old effects; keep them quarantined until external receipts and ambiguous direct tests are reconciled. Existing snapshot is `fallback/current.json`, with conditional ETag write and last-good preservation; immutable generation/pointer is proposed. Vault values and verifier belong to D1 while the key is independently managed; check the original key against the restored verifier before resuming. See [backup](cloudflare-backups.md) and [fallback](cloudflare-static-fallback.md).

## Provider and lifecycle qualification

D1 batch is the atomic boundary; no transaction covers D1, R2 and external providers. [D1 replication](https://developers.cloudflare.com/d1/best-practices/read-replication/), [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/), [Workflow rules](https://developers.cloudflare.com/workflows/build/rules-of-workflows/) and [Queues delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) inform the design, not account-specific availability or quota. See [dated comparison](deja-microservices.md) for Durable Objects, KV and K2 alternatives. Independently bootstrap account, operator identity, state backend, secrets and recovery; provision and verify private bindings and Access before routes, and hold schedules/egress until smoke checks pass. Qualify self-service enablement, limits, recovery and deletion readback per account; provider-only intervention is an explicit deferred constraint, not an assumed dependency. Platform contracts with MaPi, Melange, Cygnus, Aethersprite and Fulcrum require jointly agreed identity, scope, schema, failure and ownership; none is required by the independent Access-based initial slice.

## Existing private interfaces: verification contracts

These describe the pinned implementation; the [authority contract](deja-worker-authority.md#minimum-binding-contract-for-the-proposed-authority) is a proposed replacement boundary.

| Caller → private operation | Request | Response and failures |
| --- | --- | --- |
| Monitoring → probe `POST /test` | JSON `{checkId, checkVersion}` for saved checks, or `{endpointId, expectedStatus, advancedConfig?}` for an unsaved test; max 256,000 bytes. Unsaved auth and Vault headers are rejected. The approved registry fingerprint must match. | `200 {overall, steps, totalMs}` is diagnostic only, no observation or dispatch. Invalid input/destination `400`, oversized `413`, changed saved check or fingerprint `409`, storage `503`; caller bounds the private call to 12 seconds. Retry is a new external test, not a persisted result. |
| Probe → CAS `POST /check` | Exactly `{checkId, checkVersion, credential}`; credential contains username, password, vaultId, secretId, version and nonce. Provider is derived from approved endpoint configuration, not accepted from the caller. | Proxies target status and body unchanged and filters sensitive headers; the body can contain sensitive target content and must not be logged; `502` has generic credential/authentication failure, storage `503`. Credential/current and approved destination are rechecked before each external stage. Treat timeout as an uncertain external request and never log credentials. |
| Operations → backup `GET /health` | No body. | `200 {status:"ok"}` after bucket head; `503` on bucket failure. It does not prove export readiness. |
| Operations → backup `GET /backups?cursor=` | Optional nonempty cursor up to 2048 characters. | `200 {backups, nextCursor}`; each row has id, createdAt and state, with size and sha256 for valid manifest; bad cursor `400`. |
| Operations → backup `POST /backups` | Empty body; `x-backup-id` is 64 lowercase hex and `x-backup-created-at` is a 13-digit timestamp within the accepted window. Operations derives ID from actor and idempotency key. | `202 {id}` after Workflow create or reuse and marker write; invalid request `400`, start failure `503`. Operations then awaits audit before forwarding. Retry same actor and key if the outcome is uncertain. |
| Operations → backup `GET /backups/{id}/verify` or `/download` | 64 lowercase hex ID, no body. | Verify: `200 {valid:true, createdAt, size}` after SHA-256; download: SQL stream with no-store and attachment headers after manifest/size checks. Missing manifest `404`, size/hash mismatch `409`; no checksum authenticity guarantee. |
| Gateway → reader/admin UI asset binding | Forward the authorized request and path; admin routing rewrites its prefix. The asset Worker fetches `ASSETS`, with its configured SPA fallback for eligible paths. | Returns asset response or fallback asset; authorization is at gateway, not the asset binding. Test successful navigation/assets, missing asset, denial and compatible rollback. No UI asset binding grants domain access. |

## Case-specific failure and recovery sequences

1. **Fallback authorization and live failure:** preview-header requests bypass fallback first and go directly to gateway, even for an invalid selector. For non-preview `GET /` accepting HTML, the Worker probes the live gateway with a five-second deadline. A non-5xx unsuccessful live response propagates; on live success it probes `/api/v1/bsp/public/status` with the same deadline. A successful status returns live HTML, while a non-5xx unsuccessful status propagates. Either probe timing out, throwing or returning 5xx triggers protected fallback, which independently validates Access before reading R2; invalid identity receives 401 and a missing or invalid copy receives 503. Other requests go to the gateway, except protected fallback paths which validate Access. Exercise preview bypass, denied Access, live and status 4xx/5xx, both timeouts, missing object and live recovery.
2. **Machine-only draft:** proposed machine adapter validates issuer, audience, tenant, resource and draft-only scope; unavailable policy denies. Submit a versioned, idempotent draft command to authority; commit draft and receipt atomically. A reader projection excludes it. The proposed machine adapter cannot publish, and no machine route is currently deployed. Test cross-tenant, duplicate and stale versions.
3. **Uncertain direct send and queued redrive:** an authorized channel test checks the current channel version, audits, sends synchronously, then attempts best-effort history. A timeout or lost reply can mean the provider accepted the send. This direct test has no queued job to redrive: examine provider evidence and current destination/policy before an authorized operator initiates a separately audited new test, recognizing it may duplicate the external effect. Separately, manual notification redrive applies only to an eligible queued delivery: check readiness, current endpoint and fingerprint, and guarded eligibility before resetting the job. It is not a replay of a channel test. Webhook retries use a stable key only where the receiver deduplicates; do not blindly replay uncertain email or actions. Fence direct tests and queued redrive during restore.
4. **Retention:** scheduled probe deletes native observations older than 14 days and prunes eligible terminal delivery history in bounded batches. Verify cutoff and retained pending/claimed jobs; reconcile retention with restore and deduplication horizons before deleting receipts or proposed events. Proposed paging of native cleanup requires separate qualification.
5. **Vault and snapshot reconciliation:** restore D1 only after all writers and egress are drained; verify the original external key against the restored verifier before reading secrets, and never initialize a replacement verifier over ciphertext. Reconcile secret versions, endpoint registry and external effects before releasing work. For snapshot publication, compare D1 audit and R2 ETag/object after partial failure; retain the last good object and repair or republish under authorization. Proposed immutable generations and pointer need their own reconciliation tests because D1 and R2 cannot commit atomically.
