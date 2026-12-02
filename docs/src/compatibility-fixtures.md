# Compatibility fixtures and route matrix

This corpus records the shipped Node app, the legacy Cloudflare interface, the BSP Cloudflare interface, and upstream Better Status Page using synthetic data. The Status revision is `892bee04f1ea0fca4d91eaccef79641b1330dc05` and the upstream revision is `5453e1b537de314c313270a24b1450f137b43a9c`. These are evidence baselines. A newer release needs its own capture and assessment.

The synthetic board contains a published incident with an update, a draft, an incident with no links, an incident with no updates, a past maintenance window, and two monitors. The Node layout publishes one monitor and leaves the other internal. The pinned Worker exposes both components, so the second component measures that visibility difference. Incident creation times are equal within each fixture. Node uses passive webhook monitors while Workers use manually controlled components. Local test identities and signing keys are created for each run.

The [Node capture](https://github.com/aRustyDev/status/blob/main/docs/src/compatibility/v1/node.json), [upstream capture](https://github.com/aRustyDev/status/blob/main/docs/src/compatibility/v1/upstream.json), and [Worker capture](https://github.com/aRustyDev/status/blob/main/docs/src/compatibility/v1/worker.json) contain the browser calls and the HTTP observations. Each observation includes the role, request method and path, status, `Location`, content type, a structured response body, sanitized wire body text, and audit and incident count deltas. The wire body text preserves response formatting and ordering while replacing generated identifiers, timestamps, keys and identity fields with placeholders. The structured body supports comparison and retains fixture identifiers and identifier types. Credentials and external provider values are excluded. All `Location` values in this corpus are null.

## Route pairs

The table shows status codes for the canonical request, the trailing-slash variant and the wrong-method variant, in that order. Node and upstream have the same results. Worker routes use `/api/v1` for legacy and `/api/v1/bsp` for BSP. The capture files also include canonical, slash and wrong-method probes for the finite browser requests, with the original query strings. The Node and upstream reader inventories include the open-ended event stream; it is excluded from the finite-body replays. The separate unpaginated Worker list checks draft visibility and empty updates.

| Route | Role | Node / upstream | Legacy Worker | BSP Worker |
| --- | --- | --- | --- | --- |
| Status | reader | 200/404/404 | 200/404/404 | 200/404/404 |
| Layout | reader | 200/404/404 | 404/404/404 | 200/404/404 |
| Incident list (`limit=1`) | reader | 200/400/404 | 200/404/404 | 200/404/404 |
| Incident detail | reader | 200/404/404 | 404/404/404 | 404/404/404 |
| Maintenance list | reader | 200/404/404 | 200/404/404 | 200/404/404 |
| Admin monitors / components | reader | 403/403/404 | 403/403/403 | 403/404/403 |
| Admin incidents | reader | 403/403/404 | 403/403/403 | 403/404/403 |
| Admin maintenance | reader | 403/403/404 | 403/403/403 | 403/404/403 |
| Unsupported route | reader | 404/404/404 | 404/404/404 | 404/404/404 |
| Create incident | reader | 403/403/403 | 403/403/403 | 403/404/403 |
| Status | operator | 200/404/404 | 200/404/404 | 200/404/404 |
| Layout | operator | 200/404/404 | 404/404/404 | 200/404/404 |
| Incident list (`limit=1`) | operator | 200/400/404 | 200/404/404 | 200/404/404 |
| Incident detail | operator | 200/404/404 | 404/404/404 | 404/404/404 |
| Maintenance list | operator | 200/404/404 | 200/404/404 | 200/404/404 |
| Admin monitors / components | operator | 200/200/404 | 200/200/404 | 200/404/404 |
| Admin incidents | operator | 200/200/404 | 200/200/404 | 200/404/404 |
| Admin maintenance | operator | 200/200/404 | 200/200/404 | 200/404/404 |
| Unsupported route | operator | 404/404/404 | 404/404/404 | 404/404/404 |
| Create incident | operator | 200/200/200 | 201/201/200 | 201/404/200 |

The wrong method for a GET is PUT. The wrong method for incident creation is GET, which reaches the incident list when the role allows it. A 404 for an unsupported route or missing handler is recorded as observed evidence. Slash variants of the Node and legacy incident-create routes succeed and each creates one incident and one audit row. The BSP slash variant returns 404. Failed requests preserve both counts.

## Difference assessment

| Observation | Classification | Assessment |
| --- | --- | --- |
| Node and upstream responses and browser calls match for this fixture. | Expected from the source | The Node profile incorporates the pinned upstream behavior. |
| Legacy uses component UUID-style identifiers and `/admin/components`; BSP uses numeric aliases and `/admin/monitors`. Worker creates return 201 while Node creates return 200. | Accepted target behavior | The two Worker interfaces represent the same stored records with different identifiers and creation responses. |
| The legacy status payload uses `components`; BSP uses `monitors`. Worker incident and maintenance records include component names and versions; BSP adds numeric monitor aliases. | Accepted target behavior | These are the two shipped Worker response shapes. Node returns its own monitor, incident and maintenance schemas. |
| Node incident creation returns the incident body, legacy Worker returns a compact incident, and BSP returns its alias and version. | Accepted target behavior | A successful caller uses its profile's response shape. The opening update is included in the Worker create request. |
| Node includes branding and its stored public layout. BSP returns null branding and constructs a layout from components; legacy has no layout route. | Explicit gap | The captured Worker profile lacks the Node layout and branding behavior. |
| Node incident records include `titleTranslations`, while the captured Worker records omit it. Node maintenance records include recurrence settings; BSP emits a non-recurring UTC occurrence. | Explicit gap | These Node capabilities are outside the captured Worker profile. The recorded no-recurrence fixture alone does not qualify recurring windows. |
| Node monitor responses describe passive webhook monitors and expose Node monitor fields. Worker responses describe manual components and expose the fields supported by their profile. | Accepted target behavior | The seed represents equivalent visible services using each profile's supported model. The different monitor types and field sets are recorded in the bodies. |
| Node 404 responses include `message` and `statusCode`; Worker 404 responses contain `error`. | Accepted target behavior | The status and the profile-specific error body are recorded for each request. |
| Node serves public layout and an individual incident detail. Legacy serves neither route, and the BSP incident-detail route returns 404. | Explicit gap | The BSP detail requirement is tracked by [#61](https://github.com/aRustyDev/status/issues/61) and reader qualification work. Legacy layout and detail are absent from this baseline. |
| Node returns one incident for `limit=1`. Both Worker interfaces return all three visible fixture incidents. | Explicit gap | The BSP list ignores paging at the pinned revision. [#61](https://github.com/aRustyDev/status/issues/61) covers the reader boundary. |
| The Worker exposes the component corresponding to the Node-only internal monitor. | Explicit gap | The Worker baseline has no equivalent published-layout visibility selector. |
| Node admin list and legacy admin list accept trailing slashes. BSP admin routes reject them. Public slash and wrong-method results vary by handler and role. | Accepted target behavior | Call the recorded canonical paths and methods. The matrix preserves the exact observed status for each variant. |
| The upstream reader uses an event stream while the Worker reader uses its supported polling flow. | Accepted target behavior | Browser call inventories identify the observed transport and prefixes. |
| Drafts are absent from reader incident lists and present in operator lists. Empty incident updates and links remain visible as empty collections. | Expected from the source | The fixture checks these cases in all four profiles. |

## Reproduce the evidence

Use Node 26.10 or newer, install Chromium with Playwright, and prepare separate disposable checkouts at the two exact revisions. Run `npm ci` in each checkout. The capture command checks the revisions and rejects tracked changes, installs its temporary harness into each checkout, starts local databases and headless browsers, and removes the harness and databases on completion. It refuses to overwrite an existing harness directory or configuration. The Node browser tests run separately from the main end-to-end suite because they change the fixture database and use account rate limits.

```sh
node scripts/compatibility-capture.mjs --check /path/to/pinned-status /path/to/pinned-upstream
```

Use `--write` with the same arguments to regenerate the three versioned captures after reviewing a deliberate baseline change. The command runs the Worker gateway and scoped API entry points in local workerd with D1 and a locally signed Access assertion. Each Worker profile uses its own disposable D1 database and gateway, so successful mutation probes do not alter the other profile. Browser requests retain their normal Origin header and go through the corresponding gateway. Node uses its own cookie sessions and CSRF checks. All replay requests disable redirect following.
