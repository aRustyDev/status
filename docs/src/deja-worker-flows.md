# Deja Worker architecture, contracts and flows

Phase 4 candidate; independent review pending. Read the [Worker index](deja-workers.md), [seam inventory](deja-service-seams.md) and [system design](deja-microservices.md). Diagrams are accompanied by text because the current Astro site does not render Mermaid. All target interfaces and platform integrations below are proposed. Existing source is pinned at [Deja revision 37165ea](https://github.com/aRustyDev/status/tree/37165ea57e6878502f650db43133aaf5f37d103d).

## Physical architecture and confinement

Today the gateway calls UI and API Workers; operations, monitoring, status and probe can write the same D1. CAS holds a write-capable D1 binding even though its inspected path reads. Standalone legacy can also write when deployed; migrations, catalog synchronization and restore are administrative writers. The target confines runtime writes to a conditional authority only after every other raw D1 binding is removed. Scoped board, monitor and credential projections are distinct private interfaces, not unrestricted database reads.

```mermaid
flowchart LR
  H[Human] --> F[Access fallback] --> G[Gateway]
  G --> U[Reader and admin UI]
  G --> S[Status API]
  G --> O[Operations API]
  G --> M[Monitoring API]
  M --> P[Probe and optional CAS]
  S & O & M & P --> D[(Shared D1: current)]
  O --> B[Private backup Workflow] --> R[(Private R2)]
  O --> R
```

```mermaid
flowchart LR
  G[Gateway and APIs] --> C[Scoped commands]
  P[Probe and CAS] --> C
  G --> Q[Compartmentalized projections]
  P --> Q
  C & Q --> A[Conditional private authority] --> D[(D1)]
  X[Drained administrative migration, sync, restore] --> D
```

The proposed command stems `identity`, `domain-command`, `observation`, `dispatch` and `publication-relay`, and read stems `board-projection`, `monitor-projection` and `credential-current` are labels for unagreed contracts, not existing routes. Each must identify authenticated caller, audience, resource scope, schema compatibility, version and redaction. Never expose generic SQL or Vault plaintext via projections. Authorized commands need explicit denial, conflict, unavailable and retry behavior; same-key same-hash replay returns a receipt where supported, and conflicting use rejects. Identity upserts from all human APIs and gateway auth/me must migrate. Administrative writers require explicit stop, drain and target verification.

## Overall operation map

| Flow | Entry → authority → outcome | Failure and ownership |
| --- | --- | --- |
| Reader | Access → fallback → gateway → status → D1 projection | Deny invalid identity; eligible navigation failure may serve protected last-good snapshot. Drafts stay private. |
| Publish | Admin → operations → D1 mutation/audit/receipt and proposed event → reader/relay | Guard all side effects; delivery failure cannot undo publication. |
| Machine draft | Proposed scoped machine caller → gateway adapter → authority → draft | Machine identity and tenant mapping are undecided; deny cross-tenant and unavailable policy. No route exists today. |
| Maintenance | Admin → operations → guarded D1 command → probe/dispatch suppression | Drain egress for strict suppression; an in-flight request cannot be recalled. |
| Monitor | Gateway → monitoring → probe → approved destination → fenced observation | Gatus owns synchronized monitors; unapproved, changed or stale targets fail closed. |
| Delivery | Observation transaction → notification/action outbox → probe dispatch → approved provider | Webhook retries require receiver deduplication; email and actions have uncertain outcomes. |
| Retention | Scheduled probe → age-based native cleanup and bounded terminal-job pruning | Page size for native cleanup is proposed; do not discard receipts inside replay/restore horizon. |
| Backup/restore | Admin → operations → private backup Workflow → R2; operator restores isolated D1 | D1 and R2/audit are not atomic; fence all writers and egress, quarantine restored work. |
| Snapshot/Vault | Operations → D1 projection → conditional R2 snapshot; Vault key resolves scoped secrets | Preserve last-good snapshot; never log keys, plaintext, signed URLs or response bodies. |

## Reader, publish and machine sequence

```mermaid
sequenceDiagram
  participant H as Human or scoped machine
  participant G as Gateway
  participant O as Operations / authority
  participant D as D1
  participant R as Reader
  H->>G: Authenticated draft or publish command
  G->>O: Role / resource authorized request
  O->>D: Guarded mutation, audit, receipt, proposed event
  D-->>O: Commit or conflict
  O-->>H: Result or existing receipt
  R->>G: Authenticated board read
  G->>D: Current projection / causal read
```

A machine command remains proposed and must authenticate independently of browser Origin. Visible BSP creation (`draft=false`) and explicit publish each atomically create their proposed event with version, applicable numeric alias, audit and receipt. Zero affected rows produce none. An exact replay returns the prior receipt and creates no second event. A lost commit reply is resolved through the receipt. Read from primary or use a causally propagated D1 bookmark; replica behavior requires qualification.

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
  P->>D: Fenced observation and transition jobs
  P->>D: Claim eligible delivery
  P->>T: Send after current configuration checks
  P->>D: Settle result and prune eligible history
```

Maintenance and configuration checks gate dispatch; strict suppression requires stopping and draining already running egress. Native endpoint registry fingerprint, enabled state, observation slot, versions and current credential must match at acceptance. CAS receives a scoped credential snapshot; its current raw D1 access is not confined. Probe transaction atomically accepts observation, updates current state and enqueues enabled transitions. Webhook retries use a stable idempotency key and receiver deduplication; email is at most once and an ambiguous send is not replayed blindly. Direct operations channel tests are synchronous external calls with best-effort history and must be fenced separately from queued delivery. Existing native 14-day cleanup is a single age-based DELETE; terminal delivery records are pruned in bounded batches. See [notifications](cloudflare-notifications.md), [actions](cloudflare-actions.md), [deployment](cloudflare-deployment.md), and [Vault](cloudflare-vault-runtime.md).

## Backup, restore, fallback and Vault sequence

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

```mermaid
sequenceDiagram
  participant A as Administrator
  participant O as Operations
  participant B as Backup Workflow
  participant R as Private R2
  participant F as Fallback
  A->>O: Request export
  O->>B: Start private workflow
  B->>R: Store export and manifest
  O-->>A: 202; audit follows separately
  O->>R: Conditional ETag snapshot put
  F->>R: Read current snapshot after eligible live failure
  F-->>A: Protected last-good copy
```

The backup download checks manifest and size; verification hashes the stream. Neither checksum protects against malicious replacement of both manifest and object. Exports omit Access, configuration, secrets and Gatus. Reconcile nontransactional audit, workflow and R2 outcomes. Restored pending jobs can repeat old effects; keep them quarantined until external receipts and ambiguous direct tests are reconciled. Existing snapshot is `fallback/current.json`, with conditional ETag write and last-good preservation; immutable generation/pointer is proposed. Vault values and verifier belong to D1 while the key is independently managed; check the original key against the restored verifier before resuming. See [backup](cloudflare-backups.md) and [fallback](cloudflare-static-fallback.md).

## Provider and lifecycle qualification

D1 batch is the atomic boundary; no transaction covers D1, R2 and external providers. [D1 replication](https://developers.cloudflare.com/d1/best-practices/read-replication/), [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/), [Workflow rules](https://developers.cloudflare.com/workflows/build/rules-of-workflows/) and [Queues delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) inform the design, not account-specific availability or quota. See [dated comparison](deja-microservices.md) for Durable Objects, KV and K2 alternatives. Independently bootstrap account, operator identity, state backend, secrets and recovery; provision and verify private bindings and Access before routes, and hold schedules/egress until smoke checks pass. Qualify self-service enablement, limits, recovery and deletion readback per account; provider-only intervention is an explicit deferred constraint, not an assumed dependency. Platform contracts with MaPi, Melange, Cygnus, Aethersprite and Fulcrum require jointly agreed identity, scope, schema, failure and ownership; none is required by the independent Access-based initial slice.
