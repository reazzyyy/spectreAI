import { AiGatewayError, REGCLOUD_ALLOWED_BASE_URL } from "./transfer-policy.js";
import { estimateRegCloudCost } from "./pricing.js";
import type { GenerateTextRequest, GenerateTextResult } from "./index.js";

/** Constructor config only. The process environment is not read, so tests never see a real key. */
export interface RegCloudProviderConfig {
  baseUrl: string;
  apiKey: string;
  modelId: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * OpenAI-compatible chat client for the one allowed Reg.cloud base URL.
 * The API key stays in this config and is never copied into errors or logs.
 * `generateText` sends only server-classified D3. `listModels` sends no user text,
 * and both refuse any other base URL before fetch.
 */
export class RegCloudProvider {
  readonly providerId = "regcloud" as const;

  constructor(private readonly cfg: RegCloudProviderConfig) {}

  async listModels(): Promise<readonly string[]> {
    const payload = await this.requestJson(this.endpoint("/models"), { method: "GET" });
    const ids = readModelIds(payload);
    if (!ids) {
      throw providerError();
    }
    return ids;
  }

  async generateText(request: GenerateTextRequest): Promise<GenerateTextResult> {
    if (request.dataClass !== "D3") {
      throw new AiGatewayError("AI_DATA_POLICY_BLOCKED", "AI_DATA_POLICY_BLOCKED");
    }
    const payload = await this.requestJson(this.endpoint("/chat/completions"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: this.cfg.modelId,
        messages: request.messages,
        stream: false,
      }),
    });
    const completion = readChatCompletion(payload);
    if (!completion) {
      throw providerError();
    }
    return {
      text: completion.text,
      providerId: this.providerId,
      modelId: this.cfg.modelId,
      synthetic: false,
      usage: completion.usage,
      cost: estimateRegCloudCost(
        this.cfg.modelId,
        completion.usage.inputTokens,
        completion.usage.outputTokens,
      ),
    };
  }

  private endpoint(path: "/chat/completions" | "/models"): string {
    if (this.cfg.baseUrl.trim() !== REGCLOUD_ALLOWED_BASE_URL) {
      throw new AiGatewayError("VALIDATION_ERROR", "VALIDATION_ERROR");
    }
    return `${REGCLOUD_ALLOWED_BASE_URL}${path}`;
  }

  private async requestJson(
    url: string,
    init: { method: string; headers?: Record<string, string>; body?: string },
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(url, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${this.cfg.apiKey}`,
          ...init.headers,
        },
        body: init.body,
        redirect: "error",
        signal: AbortSignal.timeout(this.cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch {
      throw providerError();
    }

    if (!response.ok) {
      await discardBody(response);
      throw providerError();
    }

    try {
      return (await response.json()) as unknown;
    } catch {
      throw providerError();
    }
  }
}

function providerError(): AiGatewayError {
  return new AiGatewayError("AI_PROVIDER_ERROR", "AI_PROVIDER_ERROR");
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body is untrusted and must not surface in the error.
  }
}

function readChatCompletion(
  payload: unknown,
): { text: string; usage: { inputTokens: number; outputTokens: number } } | null {
  if (!isRecord(payload) || !Array.isArray(payload.choices) || payload.choices.length === 0) {
    return null;
  }
  const first = payload.choices[0];
  if (!isRecord(first) || !isRecord(first.message) || typeof first.message.content !== "string") {
    return null;
  }
  const usage = readUsage(payload.usage);
  if (!usage) {
    return null;
  }
  return { text: first.message.content, usage };
}

function readUsage(value: unknown): { inputTokens: number; outputTokens: number } | null {
  if (value === undefined || value === null) {
    return { inputTokens: 0, outputTokens: 0 };
  }
  if (
    !isRecord(value) ||
    !isTokenCount(value.prompt_tokens) ||
    !isTokenCount(value.completion_tokens)
  ) {
    return null;
  }
  return { inputTokens: value.prompt_tokens, outputTokens: value.completion_tokens };
}

function readModelIds(payload: unknown): string[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    return null;
  }
  const ids: string[] = [];
  for (const item of payload.data) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      item.id.length === 0 ||
      item.id.length > 200
    ) {
      return null;
    }
    ids.push(item.id);
  }
  return ids;
}

function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && Math.trunc(value) === value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
