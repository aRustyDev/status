# Deja Worker specification index

See the [architecture decision register](deja-architecture-decisions.md) for decision status, owners and gates.


See the [Worker-stage implementation tasks](deja-worker-tasks.md) for dependencies, acceptance and cleanup.

See the [data flows and lifecycle](deja-data-flows.md), [Cloudflare permissions](deja-cloudflare-permissions.md), and [runtime analysis](deja-runtime-analysis.md).
Phase 4 specifications and stage composition are reconciled in the [delivery plan](deja-stage-reconciliation.md); qualification remains future work. These are proposals, not deployment claims. Source revision `37165ea57e6878502f650db43133aaf5f37d103d`; design baseline `95bbc4a5ea85c2b317255f1e57abbde279037af8`. See [system design](deja-microservices.md), [seams](deja-service-seams.md), and [architecture and flows](deja-worker-flows.md).

- [Gateway](deja-worker-gateway.md)
- [Reader UI](deja-worker-reader-ui.md)
- [Admin UI](deja-worker-admin-ui.md)
- [Status API](deja-worker-status-api.md)
- [Operations API](deja-worker-operations-api.md)
- [Monitoring API](deja-worker-monitoring-api.md)
- [Probe executor](deja-worker-probe.md)
- [Optional CAS helper](deja-worker-cas.md)
- [Backup Worker and Workflow](deja-worker-backup.md)
- [Fallback Worker](deja-worker-fallback.md)
- [Conditional private authority](deja-worker-authority.md)

Dispatch, retention and relay begin as logical modules. Machine intake is provisional. Preview dispatcher and standalone legacy are existing auxiliaries, the latter an alternate deployment and D1 writer.

Fresh bootstrap requires independently controlled account access, operator identity, state backend, secret inputs and recovery credentials. Provision database and migrations, private services and bindings, approved endpoints and Access before routes. Keep schedules and egress disabled until a protected synthetic smoke operation passes. Verify rollback and teardown using scoped readback; empty logs do not prove provider-side deletion. Document each manual self-service step and actor; qualify account availability, permissions, quotas and disposal. If provider-only enablement or recovery is required, defer the capability or narrow its operating envelope; do not assume support intervention. The Access-based initial slice remains independent of provisional platform integrations. See [dated provider evidence](deja-microservices.md).

## Readiness, disable and rollback evidence by Worker

These are release gates to demonstrate in an isolated environment, not claims that tests have already passed. Record deployment revision, configuration and test results for each gate. Disable routes or capabilities first, drain in-flight requests and background work, then roll back only to a schema- and contract-compatible revision. Restore old bindings only after the new writer is fenced; never run two command-family writers concurrently.

| Worker | Readiness evidence | Disable and rollback evidence |
| --- | --- | --- |
| Gateway | Access issuer/audience and auth/me, route precedence, preview isolation, Origin and denied-role tests pass; bindings resolve. | Remove or switch route after draining; restore compatible gateway and UI/API bindings; verify protected navigation and denial. |
| Reader UI | Authorized asset and status read smoke, draft exclusion and compatible API/assets. | Switch asset binding to prior compatible release or legacy UI; verify live reader and denial. |
| Admin UI | Authorized asset and role/Origin tests, disabled controls, Gatus read-only and API compatibility. | Disable admin route or switch compatible asset version; verify commands still require API authorization. |
| Status API | Identity and scoped projection work; no raw D1 after authority cutover; causal read and denied/draft tests pass. | Drain reads, switch to compatible previous API/projection; verify draft exclusion and identity behavior. |
| Operations API | Authorized mutations, audit/receipt replay, Vault and backup readiness, dependency failure and denial tests pass. | Disable mutations, direct tests and redrive; drain and fence authority family before restoring compatible operations and bindings; verify receipts and audit. |
| Monitoring API | Scope, endpoint ownership, monitor version, private test timeout and diagnostic-only behavior verified. | Disable monitor changes and tests, drain; switch to compatible API and verify denial and saved-check conflicts. |
| Probe | Registry fingerprints, current credentials, fenced observation, scheduled dispatch and retention tests pass with isolated targets. | Disable schedule, tests and egress; drain claims and sends; reconcile uncertain sends before compatible rollback and resume. |
| CAS helper | Private-only binding, approved provider derivation, current credential guard and sanitized failure verified. | Disable CAS readiness, drain each external stage; restore compatible helper only after scoped credential and target checks pass. |
| Backup Worker / Workflow | Private health, permissions, configured database identity, export/list/verify and isolated restore drill pass; health alone is insufficient. | Disable backup creation, reconcile running Workflow, marker and audit; retain objects and use compatible previous Worker before re-enabling. |
| Fallback Worker | Access denial, eligible failure, protected R2 snapshot, preview bypass and live recovery tests pass. | Disable fallback routing or restore compatible Worker; validate Access remains enforced and last-good snapshot is retained. |
| Conditional authority | Caller grants, private bindings, conflict/receipt and projection tests, no remaining runtime raw D1 bindings, and drained administrative exceptions verified. | Stop command families and relay, drain claims, fence authority, reconcile receipts/outbox; restore only a compatible legacy writer and verify one active writer and correct audit. |

<!-- OBS-v1 -->
## Worker observability acceptance

Each active role inherits the stage-specific signal contract and operation proof. Embedded work uses the serving host. Preserve explicitly disabled roles and document their activation gate. See [Deja OBS-v1](deja-observability.md#task-observe).
