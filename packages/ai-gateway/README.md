# `@spectre/ai-gateway`

In-process AI adapter. Until **O-002** is closed, production `AiGateway` uses only `SyntheticAIProvider` (**D-012** / **D-035**). No OpenAI SDK. Production chat and generate do not call the network.

`RegCloudProvider` is an OpenAI-compatible HTTP client for Reg.cloud (`/chat/completions`, `/models`). It is not wired into `AiGateway`. Constructing the gateway with it still throws `AI_TRANSFER_BLOCKED` before any request. Do not send client documents through it. Synthetic and test use only.

## Public API

- `AI_JOB_STATUSES` / `AiJobStatus` — D-011 values only
- `AiGateway` / `SyntheticAIProvider.generateText` — synthetic only
- `GenerateTextResult` — `providerId` and `modelId` are strings; `synthetic` is boolean. The synthetic provider still returns `providerId: "synthetic"`, `modelId: "synthetic-echo"`, `synthetic: true`
- `RegCloudProvider` — Reg.cloud chat client. Key, base URL, and model id come from the constructor, not from the environment. Provider failures are `AI_PROVIDER_ERROR` and do not include the response body or the key
- `AiGatewayError` with codes `AI_DATA_POLICY_BLOCKED`, `AI_TRANSFER_BLOCKED`, `VALIDATION_ERROR`, `AI_PROVIDER_ERROR`
- `classifyUntrustedText` — server label for chat and posted text (`D3`)
- `assertTransferAllowed` — refuses an external mode. D3 and D4 stay refused even if another class is later allowed. Env `AI_PROVIDER` / `AI_EXECUTION_MODE` cannot open a network path.

## Policy

Chat and posted text are `D3`. The in-process synthetic adapter may run them. An external provider is refused before any network call, and the refusal does not include the text. `O-002` stays open. `RegCloudProvider` does not loosen that gate.

```bash
pnpm --filter @spectre/ai-gateway test
```

Canonical product gateway spec: `docs/14-ai-provider-and-model-gateway.md`.
