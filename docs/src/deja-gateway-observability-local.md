# Local Gateway routing evidence

The Gateway routing test uses synthetic private bindings to exercise baseline and selected paths, malformed selectors, wrong-audience responses, missing and disabled routes, a destination outage and recovery. A local journal checks that a rejected selector does not reach the selected or baseline destination. It checks the emitted Gateway event fields and verifies that a logging failure does not alter an authorization decision.

The synthetic identity response does not independently verify an Access JWT. The journal and local event capture do not establish a complete cross-component trace, metrics export, automatic-capture redaction, restricted telemetry reader access or an independently accepted OBS-v1 result. The protected-publication fixture exercises additional local Access and publication paths. Hosted routing and independent review remain open. Delivery stays disabled.
