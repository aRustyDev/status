# Local Gateway routing evidence

<a id="sig-gateway"></a>
The [Gateway observation](deja-observability.md#sig-gateway) follows a request through Access, selector lookup and the chosen destination. Run the following from the repository root with locked dependencies installed.

```sh
node --import tsx --test apps/gateway/test/*.test.mts
node --import tsx --test --test-name-pattern='Gateway OBS-v1' apps/worker/test/api.test.ts
USE_WORKERS_D1=1 node --import tsx --test --test-name-pattern='Gateway OBS-v1' apps/worker/test/api.test.ts
```

The first suite includes synthetic identity and binding failures. The second and third commands run the same local exercise with SQLite and Miniflare D1 respectively. They use the real application verifier with ephemeral signed JWTs and an intercepted signing-key lookup. The two Gateway entry points and dispatcher run in Node with local private bindings and synthetic assets. No hosted Access, staging selector, live flags, deployed telemetry or delivery is involved.

The driver journals binding calls separately from the collector. Inspect the diagnostic for the source digest, status counts, metric totals, gaps and elapsed milliseconds. The digest covers Gateway, scope, dispatcher and Worker entry files. Pin the entire checkout separately for review. The collector wraps each invocation and binding call, joins the application event to the automatically captured parent and child spans through private async context and records a single top-level latency and outcome delta. The root and selected Gateway emit separate events. The collector never trusts an incoming trace label. Only bounded outcomes group metrics. The authorized reader queries this run and release by opaque invocation ID. Wrong-reader, wrong-release and post-cleanup queries must fail.

<a id="gate-gateway"></a>
Expect 20 root requests. Verify nine successes, seven authorization denials, three other client errors and one unavailable destination against the journal. Include a wrong audience, expired and absent tokens, a forbidden admin asset, a malformed selector, a crossed mapping, retirement, destination failure and restoration. Check the asset recipient, no-store response and returned release. Only valid selected requests may reach selected assets. The neighboring binding must stay idle.

Capture every local attempt in memory. Drop logs, traces and metrics in turn, then all three on an authorized request. Each loss must be detected independently and the next request must rejoin. Two deliberate losses leave 18 metric samples. The missing samples stay unknown. Scan structured events, automatic local spans, exceptions and query output for synthetic secrets and personal data before printing aggregates. The collector closes and clears records in teardown. Timings measure local wall time including the harness. Isolate CPU, memory, provider capture and on-call alert behavior remain unmeasured. Independent review is required for DEJ-P-43. Keep [hosted evidence](deja-observability.md#gate-observed) separate.
