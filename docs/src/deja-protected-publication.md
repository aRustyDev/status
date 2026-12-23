# Deja protected publication bootstrap

This run covers the local portion of T-BOOT, T-SEC and T-POC. It serves one synthetic board through the real Gateway, scoped Operations and Status APIs, and built UI assets. Operations and Status share a disposable local D1 database. The signed assertions and signing keys are generated for this run. [Milestone and dependencies](deja-implementation-roadmap.md) · [Local Workers runtime](https://developers.cloudflare.com/workers/local-development/)

## Recreate the local board

Use a clean checkout, the Node version in `.nvmrc` or a compatible release, and the repository lockfile. Run from the checkout root.

```sh
npm ci
npm run bootstrap:deja
```

The command builds the admin and status UIs, creates fresh state, applies the full D1 migration history through Wrangler with `--local`, and verifies the migration ledger against the source directory. It uses the compatibility date and migrations path from the branch-preview manifest. No Cloudflare credentials are needed. The only configured outbound response is the synthetic Access keyset. Schedules, probes, delivery, backup and fallback have no bindings or triggers in this scope. [D1 migration commands](https://developers.cloudflare.com/d1/reference/migrations/)

- **Before serving**, the harness enrolls three local assertions as viewers. It elevates the bootstrap identity in the isolated D1 database, then assigns the operator role through the authenticated admin API. The viewer cannot open restricted assets or publish.
- **While serving**, a draft stays out of the viewer projection. A foreign Origin and stale command are denied. An injected audit-write failure leaves the draft, audit and receipt ledger unchanged. Retrying the command commits revision 2, which the viewer reads immediately. The identical request reuses its receipt; changing raw whitespace or the query with the same key is rejected.
- **After serving**, the same bundle reopens the database and verifies the board and receipt. The harness closes workerd, removes its owned state directory and verifies deletion, including after a failed check. Its JSON lines record the base revision, bundle digests, migration count and phase outcomes. The injected failure intentionally emits one Worker error.

## Hosted acceptance

Use the existing [schema preview controller](branch-previews.md) for dedicated D1, private bindings and release teardown. It already implements self-service provisioning and migration. The local runner uses only disposable Wrangler state. Assign a provisioner and an independent rollback operator before admitting a hosted test. Record the account and approved Access application, the test scope, the owning identities, the expected GitHub CI commit and the teardown owner. Use fresh schema state for the write test.

1. Enroll a separately scoped operator and a viewer. For role bootstrap and independent audit readback, verify the dedicated D1 database ID from the controller inventory against the preview release before accessing SQL. Apply the scoped role update from the [first administrator procedure](cloudflare-deployment.md#bootstrap-the-first-administrator) using that database. Address SQL commands by the isolated database ID.
2. Confirm the exact tested commit and selector in the [Branch previews deploy summary](staging-preview-browser.md) and record the serving UI mode. The local UI uses `bsp`. Send `X-Status-Preview: <selector>` with every direct API request and apply normal Access authentication. Read back `X-Status-Preview-Commit` before each write and check it on the response. If the release changes or the response is lost, stop and reconcile the targeted release's receipt before retrying. The preview viewer principal cannot qualify the operator write. Verify allowed publication, viewer and Origin denials, stale and exact replay cases, the committed viewer read and dedicated D1 audit and receipt readback. The injected SQL audit failure stays in the local fixture.
3. The second operator repeats the bootstrap and rehearses revocation or rollback. Retire the owned schema preview through the controller, confirm that the selector can no longer serve it, and verify resource deletion against control-plane readback. If any prerequisite is missing, hold hosted acceptance and retain the local receipt.

The local fixture uses synthetic Access assertions and a local workerd process. Hosted Access, release identity, second-operator recovery, and hosted resource retirement require separate evidence. The preview provisioning path uses pinned repository tools and documented self-service.

## Rollback and observation handoff

The local bootstrap pairs an injected audit rejection (500) with a successful retry (200). For each attempt the fixture checks one operations sample and one gateway sample with the same synthetic trace UUID. It checks the exact field set, bundle digests, status and finite nonnegative elapsed milliseconds. The service binding and trace header exist only in the test. Zero milliseconds is valid with the local clock. These samples cannot establish a hosted latency target.

For a future isolated rehearsal, record each item below in the access-controlled run receipt. Omit bearer values, emails, request bodies, signed links and raw logs.

| Phase | Required evidence |
| --- | --- |
| Before | Record authorization, scope, expiry, provisioner, independent rollback operator, verifier, selector, CI run and full commit. Match the dedicated database and release to controller inventory. Capture the prior release, grants and delivery-off settings. Stop on shared state, identity overlap between operators or ambiguous ownership. |
| During | Match the preview selector and exact response commit. Record a sanitized trace ID, release versions, status, bounded timing samples and missing events at both boundaries. Correlate the committed audit and receipt with the replay. Use the synthetic failure only locally. Keep scheduling, outbound delivery and live transports off. |
| Rollback | The independent operator repeats bootstrap against the scoped fixture, revokes the temporary grant or restores the approved prior release, and demonstrates denial with the prior grant and continued authorized reads. Record before and after versions and counts. Stop on drift, unexpected delivery or missing evidence. |
| After | The teardown owner retires only the approved preview through the controller. A separate readback must show selector rejection, dedicated database and release retirement, revoked temporary access, no pending delivery and an unchanged baseline. Record receipt location, retention expiry and the owner of every residual item. |

This checklist prepares a rehearsal. A single-operator run leaves the independent rollback gate open.

<a id="gate-inert-publication"></a>
## Interrupted publication with delivery disabled

With locked dependencies installed, run the existing bootstrap and a second isolated exercise from the repository root.

```sh
DEJA_FIXTURE_TRANSPORT='' WRANGLER_SEND_METRICS=false npm run bootstrap:deja
DEJA_FIXTURE_TRANSPORT='' WRANGLER_SEND_METRICS=false node apps/worker/test/deja-protected-publication.mjs --inert-outbox
node --import tsx --test apps/worker/test/publication-mode.test.ts
```

The second run starts fresh local D1 and enables only the Operations binding `LOCAL_PUBLICATION_OUTBOX_ONLY=true` in the local environment. It rejects a configured fixture transport. The normal incident transaction writes an obligation for the reserved application `local-disabled`, outside the relay's accepted UUID namespace. No producer credential or sender is bound. A conflicting transport configuration cannot enable the relay in this mode.

<a id="sig-inert-publication"></a>
Check the independent D1 readbacks and the `inert-publication-recovery` summary. Audit, outbox and receipt faults must each leave the original draft and no partial effects. The test discards the first successful response at the Gateway wrapper after the private API returns 200. The caller gets an empty 502. Restart the runtime on the same temporary database, then retry identical bytes alongside changed bytes and a different actor. Expect 200, 409 and 403 respectively. Confirm one published revision, one publication audit, one publication receipt, the same pending envelope and zero send attempts after a local relay tick. Check that the viewer sees the committed incident. Teardown must report `local-fixture-removed`.

Keep this local witness separate from the earlier seeded rollback fixture, hosted writer authority, real projection latency and Aethersprite delivery. It prepares [Operations observation](deja-observability.md#sig-operations). End-to-end telemetry loss, complete command correlation and independent review remain open.
