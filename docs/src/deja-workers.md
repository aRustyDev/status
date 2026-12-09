# Deja Worker specification index

Phase 3 accepted for progression; phase 4 independent review pending. These are proposals, not deployment claims. Source revision `37165ea57e6878502f650db43133aaf5f37d103d`; design baseline `95bbc4a5ea85c2b317255f1e57abbde279037af8`. See [system design](deja-microservices.md), [seams](deja-service-seams.md), and [architecture and flows](deja-worker-flows.md).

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
