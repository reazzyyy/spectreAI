# `@spectre/ai-gateway`

In-process AI adapter with opt-in external routing. By default the production `AiGateway` uses `SyntheticAIProvider` in-process (no network). When a Reg.cloud API key is configured **and** the environment requests external mode, `createGatewayFromEnv` routes to `RegCloudProvider` (owner decision D-046). No OpenAI SDK.

## Public API

- `AI_JOB_STATUSES` / `AiJobStatus` — D-011 values only.
- `AiGateway` / `SyntheticAIProvider.generateText` — synthetic default; returns `cost: { amount: "0", currency: "RUB" }`.
- `resolveAiRouting(env)` / `createGatewayFromEnv(env)` — the opt-in switch. `AI_EXECUTION_MODE` and `AI_PROVIDER` are validated separately. RegCloud is built only when a key is set and those flags request external without a conflict. A partial opt-in stays synthetic. Unknown values, conflicts, and any base URL other than `https://ai.reg.cloud/v1` throw `AI_CONFIG_INVALID`. The public snapshot has no API key.
- `GenerateTextResult` — `providerId`/`modelId` are strings, `synthetic` is boolean, `cost` is `{ amount, currency } | null`.
- `RegCloudProvider` — Reg.cloud chat client (`POST /chat/completions`, `GET /models`). Key, base URL, and model id come from the constructor. Provider failures are `AI_PROVIDER_ERROR` without the response body or the key.
- `estimateRegCloudCost` — ₽ cost from `pricing.ts` (monitoring estimate; verify the catalog).
- `AiGatewayError` codes: `AI_CONFIG_INVALID`, `AI_DATA_POLICY_BLOCKED`, `AI_PROVIDER_NOT_ALLOWED`, `VALIDATION_ERROR`, `AI_PROVIDER_ERROR`. Messages are the same stable codes. They do not include keys, URLs, or prompt text.
- `classifyUntrustedText` — server label for chat and posted text (`D3`). It does not inspect pasted documents or secrets.
- `assertTransferAllowed` — external calls allow D3 only. Synthetic in-process still allows the known classes. O-002 is not closed.

## Policy

Chat and posted text are `D3`. External transfer is opt-in RegCloud for that class only (D-046). The factory constructs `SyntheticAIProvider` or `RegCloudProvider` and does not trust a bare `providerId`. The chat worker does not use the external gateway until QR2-S05. Provider errors never include the key or the response body.

```bash
pnpm --filter @spectre/ai-gateway test
pnpm --filter @spectre/ai-gateway benchmark
```

## Benchmark (synthetic/test only)

The benchmark still owns hardcoded `synthetic_fixture` prompts and does not reclassify them as D3. QR2-S01 exits with code 2 before any network call, including `listModels`, until a separate QR2-S08 approval. The script, fixtures, and price table stay in the tree. A live run is not part of CI. Legal scoring weights are not approved.

The catalog, latency, and price report is still implemented behind that refusal. It does not run in QR2-S01. Prices remain a 2026-11-26 snapshot. Do not put client documents in fixtures. `.env.example` has commented placeholders only.

Canonical product gateway spec: `docs/14-ai-provider-and-model-gateway.md`.
