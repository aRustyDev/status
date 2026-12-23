# CAS preview observability containment

The preview controller writes CAS fixture configuration with Workers observability, logs and traces explicitly disabled. The focused configuration test checks the generated settings for the normal fixture and the OAuth2 fixture variant. No CAS target traffic is required for this test.

The preview workflow pins a controller action revision. Until the corrected controller is published and the workflow pin is updated, the deployed controller may still generate the previous settings. Keep CAS fixture activation blocked. Runtime readback and independently reviewed caller-side substitutes remain separate requirements. See [CAS observability](deja-observability.md#sig-cas) and [CAS Worker](deja-worker-cas.md).
