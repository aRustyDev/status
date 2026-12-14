# Deja’s local Aethersprite publication proof

Deja writes the versioned publication envelope to D1 in the same batch as the incident, audit and mutation receipt. The envelope contains the incident ID and revision. It omits incident content and actor identity. Operations scans eligible D1 rows in bounded batches and submits the persisted bytes with the original event ID through the scoped producer binding. A matching 201 or the pinned producer’s `EventAlreadyIngested` confirms durable admission. An ambiguous response leaves the row pending for retry. Explicit rejection or event conflict quarantines the row for inspection. Admission and receiver delivery have separate receipts.

The relay requires the local deployment label, a scoped application ID, a fixture token and an explicit service binding. Operations is its only scheduled entry point. The schema preview keeps delivery off. The ordinary protected-publication bootstrap runs without any transport bindings. [Atomic write gate](../deja-worker-tasks.md#t-write) · [Relay gate](../deja-worker-tasks.md#t-relay) · [Protected publication](../deja-protected-publication.md)

## Reproduce

Use the repository’s Node version, npm, and local Docker. The script expects the pinned PostgreSQL image already available locally and a cHook0f checkout with commit `70fa04dc4fa89b265cc37daec29bd7454325fb61`. It extracts that Git tree, installs its locked runtime dependencies, and runs real Deja code in workerd and the pinned Aethersprite handlers against loopback PostgreSQL. Synthetic fixtures substitute for Access, the signer, the broker trigger and the HTTPS carrier. The receiver verifies the actual signature and stores effects in its own database. The alert follows the existing authenticated channel-test route and has a separate receiver receipt. The script uses disposable fixture state and credentials. [Pinned Aethersprite producer, dispatcher and receiver](https://github.com/aRustyDev/cHook0f/tree/70fa04dc4fa89b265cc37daec29bd7454325fb61/experiments/outbound-hosted)

```sh
npm ci
bash scripts/deja-aethersprite-local.sh /path/to/cHook0f
```

Before the run, the script checks the source pin and local image. During the run, PostgreSQL ports are bound to loopback, Deja’s outbound services are allowlisted in the fixture, and receiver-side receipts are checked with a scoped PostgreSQL verifier. After delivery drains, the old producer token and the foreign scope are denied. The script disposes of Miniflare and removes its local D1 state, PostgreSQL container and extracted source.

## Local execution

The proof ran from `codex/deja-aethersprite-local`, based on Deja `327cec77ed9b09063b461ee99926984ba72aa167`, with Node 26.14.0 and all 25 migrations. The reproduction command exited successfully. The [redacted run records](run.jsonl) include the runtime bundle digests, source and image pins, and per-case observations.

<a id="gate-atomic-publication"></a>

### Atomic publication and replay

**Passed.** Access and Origin denials, stale versions and deliberately failed audit and outbox inserts preserved the previous state. An exact replay kept one outbox row for the published revision, through a Worker restart. The BSP visible-create path also admitted one event on exact replay. [Write acceptance](../deja-worker-tasks.md#t-write)

<a id="gate-admission-replay"></a>

### Loss of the producer acknowledgment

**Passed.** A fixture returned 503 after PostgreSQL committed. Deja recorded the result as unconfirmed. When due again, it sent the same bytes, accepted the producer’s scoped duplicate verdict, and bound the D1 admission state to the original event. The origin verifier found one event. [Relay acceptance](../deja-worker-tasks.md#t-relay)

<a id="gate-signed-delivery"></a>

### Receiver outage, signed delivery and loss of acknowledgment

**Passed.** The outage left the viewer projection readable and a retry pending in PostgreSQL. A scoped signer fixture supplied version 1. The receiver committed a byte-exact signed effect and its acknowledgment was dropped. The dispatcher recovered through the same attempt lease. The receiver independently returned the original receipt and the verifier found one logical effect. [Relay acceptance](../deja-worker-tasks.md#t-relay)

<a id="gate-alert-and-cleanup"></a>

### Test alert, staging fence and cleanup

**Passed.** The operator was denied the test-alert send. The administrator’s synthetic send left one receiver-side receipt and a `sent` history entry in Deja. With the staging environment label, publication succeeded with an empty outbox delta and the scheduled relay made zero producer calls even with fixture bindings present. After drain, the old producer token and foreign scope were denied and local fixtures were removed. [Delivery gate](../deja-worker-tasks.md#t-delivery) · [Fixture retirement](../deja-worker-tasks.md#t-retire-fix)

<a id="gate-hosted"></a>

## Hosted gate

**Blocked.** Hosted protected publication needs the separate isolated schema-preview receipt for exact build identity, real Access roles and independent rollback and teardown. Hosted delivery also needs an approved Deja pairing with an Aethersprite producer, a Cygnus signing reference, an owned receiver, scoped identities and a teardown plan. The local integration has no hosted deployment settings. [External contract gate](../deja-worker-tasks.md#t-contract) · [Hosted acceptance](../deja-protected-publication.md#hosted-acceptance)
