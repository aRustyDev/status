# Deja microservices: initial system design

Status: initial proposal, 2026-12-09. This is a phase 1 inventory, not an approved decomposition or a deployment claim. See the [operation and seam inventory](deja-service-seams.md). Baseline: Deja repository commit `37165ea57e6878502f650db43133aaf5f37d103d`; the incorporated Better Status Page source is pinned in [UPSTREAM](UPSTREAM.md) at `5453e1b537de314c313270a24b1450f137b43a9c`. The Node and Cloudflare profiles are distinct; upstream features do not establish Cloudflare parity.

## Evidence and existing constraints

The committed [Cloudflare deployment](cloudflare-deployment.md), [storage](cloudflare-storage.md), [notifications](cloudflare-notifications.md), [actions](cloudflare-actions.md), [backup](cloudflare-backups.md), and [fallback](cloudflare-static-fallback.md) documents describe the implemented profile and its documented operational procedures. Deployment documentation describes a staging configuration, not proof that every optional capability is currently enabled. Its November 23 staging monitor-editor verification has the stated scope; Gatus read-only behavior was checked locally because staging lacked Gatus monitors. The storage suite's SQL dump and mocked export test does not establish a real export/restore drill. Compatibility captures in the prior plan concern `892bee04f1ea0fca4d91eaccef79641b1330dc05`, not this baseline.

The uncommitted proposed `status-plan` evidence snapshot is held outside this repository at `runs/20261209-deja-design/source-evidence/status-plan` in the Skyaflaum workspace, with `status-plan-digests.json` alongside it. It is a historical draft, not an approved or current implementation. Its C-001–C-006 and F-001–F-008 identities and proposed W-001–W-013 work remain useful trace references; check the snapshot and its digest before relying on individual findings. It preserves existing issue references including [#20](https://github.com/aRustyDev/status/issues/20), [#39](https://github.com/aRustyDev/status/issues/39), [#45](https://github.com/aRustyDev/status/issues/45), [#56](https://github.com/aRustyDev/status/issues/56), [#57](https://github.com/aRustyDev/status/issues/57), [#59](https://github.com/aRustyDev/status/issues/59), [#60](https://github.com/aRustyDev/status/issues/60), [#61](https://github.com/aRustyDev/status/issues/61), [#62](https://github.com/aRustyDev/status/issues/62), [#64](https://github.com/aRustyDev/status/issues/64), [#65](https://github.com/aRustyDev/status/issues/65), and [#85](https://github.com/aRustyDev/status/issues/85). Preserve the repository's existing decisions, including Access protection, external Gatus ownership, approved HTTPS destinations, and the monitor-editor placeholders tracked by issues #4–#12; this proposal does not supersede them.

## Existing profile

The staging gateway owns the custom-domain route, serves the adapted upstream reader and admin through UI Workers, and routes status, monitoring, and operations APIs to internal Workers. Legacy UI remains a rollback option. Access protects the hostname; gateway asset authorization calls operations `/api/v1/auth/me`. API requests enforce Access identity and application roles. Protected human reads can upsert D1 identities: the status API reads status-domain data but is not physically a read-only D1 consumer. Preview identity prechecks validate issuer and audience; synthetic preview identity is ephemeral. See [deployment](cloudflare-deployment.md) and [branch previews](branch-previews.md).

Operations owns administrative interfaces and private integrations, monitoring handles monitor editing and tests, status supplies reader data, and the scheduled probe executes approved checks and background work. These are existing deployment roles, not independently owned data services: they share one D1 database. Gatus owns its source data and synchronized Gatus monitors are read-only in Deja. Native endpoint identities are deployment-controlled and synchronized; probe changes cannot authorize a destination. [Storage](cloudflare-storage.md) documents batches, guarded writes, idempotency receipts, optimistic versions and observation fencing. It is the authority for users, roles, incidents, maintenance, monitor settings and observations, audit, Vault metadata, delivery and action state. R2 stores fallback snapshots and exports; it does not own domain writes. Cloudflare Access, Worker configuration, keys, and Gatus data are outside the export.

## Proposed logical boundaries

The initial decomposition retains **one Deja domain write authority** for all transactional domain mutations and receipts. It may initially be embedded in existing Workers; a later private command service is a candidate, not a current implementation. Edge/UI admits requests; read serves committed projections; operations authorizes human commands; monitoring/probe executes approved targets and submits fenced observations; delivery/retention processes committed jobs and bounded cleanup; recovery controls exports and restoration. Logical boundaries do not by themselves imply separate deployments, D1 databases, or new providers. In particular, a split cannot break the atomic result, audit, receipt and outbox invariants described by [storage](cloudflare-storage.md).

```mermaid
flowchart LR
  human[Reader / operator] --> edge[Access and gateway / UI]
  machine[Scoped machine caller - proposed] --> edge
  edge --> read[Status read]
  edge --> ops[Operations / authorization]
  edge --> mon[Monitoring API]
  mon --> probe[Probe and approved targets]
  probe --> writer[Deja domain write authority - proposed]
  ops --> writer
  writer --> db[(D1 domain state and outboxes)]
  read --> db
  db --> delivery[Delivery / retention]
  delivery --> sinks[Approved email / HTTPS destinations]
  ops --> recovery[Private backup Workflow]
  recovery --> archive[(Private R2 exports)]
  ops --> fallback[(Private R2 snapshot)]
  fallback --> edge
  gatus[Gatus source] --> writer
```

Arrows are logical dependencies, not promises that all existing Workers call a single writer today. The fallback Worker sits in front of the gateway and serves a protected snapshot only on specified navigation failure; see [fallback](cloudflare-static-fallback.md). The operations and monitoring APIs and probe currently access the same D1 binding directly. A proposed machine route and platform publication outbox do not exist merely because they appear in this diagram.

## Two different slices

The smallest useful architecture PoC is one private board with a synthetic incident draft and operator publication, followed by an authenticated reader observing the committed state. It can use existing Access, roles, operations and D1 in one environment, without shared platform integrations or outbound delivery. Exercise denied viewer writes, stale mutation/retry, draft exclusion, and publication visibility; preserve the existing data and audit semantics. This is a proposed initial architectural slice, not the prior status-plan PoC: that draft instead measures pinned wire contracts, D1/Workers capacity and an allowlisted DNS runner before deciding later capabilities. Both require separately scoped evidence.

The **aspirational platform pilot** in Skyaflaum's `docs/microservices/architecture/greenfield/index.md` (anchors `op-deja-pilot`, `dec-contracts`, `dec-bootstrap`) adds one machine source, operator OIDC sign-in, policy checks, two-tenant denial, one notification channel, one outbound webhook destination and a benign flag experiment. Deja remains incident authority and commits a versioned publication event with the mutation in an outbox; that publication outbox and machine draft command are proposals, not existing incident behavior. An independently retried relay must tolerate lost replies and deduplicate by stable event ID. The platform pilot's requirements are not evidence that those integrations or tenant boundaries are implemented.

## Integration contracts and decisions

| Candidate | Proposed ownership and contract | Open qualification / failure boundary |
| --- | --- | --- |
| MaPi | Identity/session and issuer own principals and signed tokens; Deja validates audience and maps a principal to its own resource. | Exact issuer candidate, token lifecycle and break-glass access; retain independent Access recovery while qualifying. |
| Melange | Policy service owns relationships and check revisions; Deja owns board and operation definitions and enforces the decision. | Tenant IDs, consistency and revocation freshness, availability and denial behavior. |
| Cygnus | Secret service owns versioned credentials; Deja refers to scoped versions and owns destination approval. | Bootstrap identity, rotation, caching and failure behavior; dynamic leases are not assumed. |
| Aethersprite | Webhook service owns destination registration, durable attempts and receipts; Deja owns publication event ID and payload. | Contract version, signing, retries, receiver deduplication and replay; delivery outage must not reverse publication. |
| Fulcrum | Flag service owns assignment; Deja owns safe defaults and records exposure only when applicable. | One assignment authority, stable bucketing and hosted qualification; flag failure must preserve the board. |

These contracts are provisional and derived from the Skyaflaum architecture draft, not evidence of a deployed integration. Tenant/resource identifiers, schema ownership, error semantics, security and compatibility windows need joint decisions. Independent deployments must tolerate old and new versions, preserve rollback compatibility and not require every optional integration for a reader or a domain write.

Fresh environments need an operator-controlled bootstrap of account, identity, D1, migration state, private bindings, approved endpoints, secrets, Access and routes, followed by a protected smoke operation and verified cleanup. Prefer reproducible self-service provisioning where supported; exact product, account, permissions, quota, provider coverage, recovery and disposal guarantees remain unqualified. Issuer, secret storage and deployment/recovery controls must not depend circularly on themselves. No support intervention or hosted qualification is asserted here. Platform contract owners, stage operators and recovery objectives remain open.
