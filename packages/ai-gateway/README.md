# `@spectre/ai-gateway`

In-process AI adapter with opt-in external routing. By default the production `AiGateway` uses `SyntheticAIProvider` in-process (no network). When a Reg.cloud API key is configured **and** the environment requests external mode, `createGatewayFromEnv` routes to `RegCloudProvider` (owner decision D-046). No OpenAI SDK.

## Public API

- `AI_JOB_STATUSES` / `AiJobStatus` — D-011 values only.
- `AiGateway` / `SyntheticAIProvider.generateText` — synthetic default; returns `cost: { amount: "0", currency: "RUB" }`.
- `createGatewayFromEnv(env)` — the single opt-in switch for external transfer. Returns a Reg.cloud-backed gateway only when `REGCLOUD_API_KEY` is set and `AI_EXECUTION_MODE=external` / `AI_PROVIDER=regcloud`; otherwise returns the synthetic gateway.
- `GenerateTextResult` — `providerId`/`modelId` are strings, `synthetic` is boolean, `cost` is `{ amount, currency } | null`.
- `RegCloudProvider` — Reg.cloud chat client (`POST /chat/completions`, `GET /models`). Key, base URL, and model id come from the constructor. Provider failures are `AI_PROVIDER_ERROR` without the response body or the key.
- `estimateRegCloudCost` — ₽ cost from `pricing.ts` (monitoring estimate; verify the catalog).
- `AiGatewayError` codes: `AI_DATA_POLICY_BLOCKED`, `VALIDATION_ERROR`, `AI_PROVIDER_ERROR`.
- `classifyUntrustedText` — server label for chat and posted text (`D3`).
- `assertTransferAllowed` — external mode is now allowed (D-046). The external path is reachable only via `createGatewayFromEnv`.

## Policy

Chat and posted text are `D3`. With no provider configured they run in-process via the synthetic adapter. External transfer to Reg.cloud is opt-in (key + external mode). Provider errors never include the key or the response body.

```bash
pnpm --filter @spectre/ai-gateway test
pnpm --filter @spectre/ai-gateway benchmark
```

## Benchmark (synthetic/test only)

The benchmark calls `RegCloudProvider` directly with hardcoded `synthetic_fixture`; it does not go through the production `AiGateway`.

It reads `REGCLOUD_API_KEY` and optional `REGCLOUD_BASE_URL` (default `https://ai.reg.cloud/v1`) from the environment, then from the repo `.env` only for keys that are still empty. A missing key exits with code 2. Extra arguments exit with code 2: there is no path to pass a prompt in. Fixtures are hardcoded in `scripts/fixtures.ts` and must stay `synthetic_fixture`.

The report lists catalog model ids, then latency, token counts, and an approximate ruble cost for the D-044 shortlist. Replies are truncated to 80 characters. The API key, full prompts, and provider error bodies are not printed. Prices are a 2026-11-26 snapshot — verify them against the current catalog before using the figure.

Do not put client documents in fixtures. `.env.example` has commented placeholders only. The live run is manual, in a test environment, and is not part of CI.

Canonical product gateway spec: `docs/14-ai-provider-and-model-gateway.md`.
