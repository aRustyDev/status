# CAS privacy and local caller evidence

<a id="gate-cas"></a>
Keep the [CAS helper](deja-worker-cas.md) private. Never enable target logs, traces or invocation capture. Both standalone configurations and the generated normal and OAuth2 CAS fixture configurations must disable all three observability switches. The default Probe has no CAS grant. The preview workflows select the immutable controller from [#204](https://github.com/aRustyDev/status/pull/204). Check the effective deployed revision separately before allowing any fixture activation.

```sh
npm test --prefix .github/actions/branch-previews
npm run test -w @status/probe
npm run typecheck -w @status/probe
```

Install both dependency locks before running. Use a full checkout containing the pinned commit and current origin/main. Shallow CI skips the historical controller check. Verify the exact pin, its ancestry, the tested generator, private-only bindings, disabled default settings and the retired selector denial. Do not deploy or contact a provider for these checks.

<a id="sig-cas-caller"></a>
The proposed substitutes for [CAS logs and traces](deja-observability.md#sig-cas) are restricted to the Probe caller. A local counter groups the caller span by a bounded outcome. A returned response means the helper replied without an authentication failure. The monitor evaluates its status separately. No target response, URL, ticket, credential snapshot, provider timings, free-form error or body enters that span. The fixture independently counts synthetic helper, provider and target calls. The target receives no tracer. Export only aggregate counts and remove all local records after the run.

Expect two returns, two denials, two unavailable bindings, one transport failure and one timeout. Exercise stale credential version, changed target, absent and invalid binding, thrown failure, deadline and recovery. The direct malformed request and disabled caller must have zero provider effects. Verify only two synthetic target calls. The manual and scheduled controls also verify a changed nonce and rotation during authentication. A malformed binding is distinct from a working binding wired to an unauthorized service. Actual deployment wiring, effective capture settings and access restrictions need their own readback.

The Deja design lead owns the substitute proposal pending independent review of each restricted signal. Reopen both decisions when the caller, helper, controller, bindings, capture policy or provider scope changes. A local denial or mock success cannot authorize activation.
