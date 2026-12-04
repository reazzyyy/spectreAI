import { afterEach, describe, expect, it, vi } from "vitest";
import { AiGatewayError } from "./transfer-policy.js";
import { RegCloudProvider } from "./regcloud-provider.js";

const apiKey = "sk-regcloud-test-key";
const request = {
  operationId: "bench-1",
  dataClass: "D3" as const,
  messages: [{ role: "user" as const, content: "synthetic_fixture ping" }],
};

function provider(overrides?: { baseUrl?: string; timeoutMs?: number }) {
  return new RegCloudProvider({
    baseUrl: overrides?.baseUrl ?? "https://ai.reg.cloud/v1",
    apiKey,
    modelId: "deepseek-v4.1-flash",
    timeoutMs: overrides?.timeoutMs,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RegCloudProvider", () => {
  it("posts a chat completion and maps text and token usage", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "pong" } }],
          usage: { prompt_tokens: 11, completion_tokens: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await provider().generateText(request);

    expect(result).toEqual({
      text: "pong",
      providerId: "regcloud",
      modelId: "deepseek-v4.1-flash",
      synthetic: false,
      usage: { inputTokens: 11, outputTokens: 1 },
      cost: { amount: "0.00076500", currency: "RUB" },
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://ai.reg.cloud/v1/chat/completions",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          messages: request.messages,
          stream: false,
        }),
        redirect: "error",
      }),
    );
  });

  it("maps a provider HTTP error to AiGatewayError without the response body", async () => {
    const body = "SECRET-PROVIDER-BODY";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { message: body } }), { status: 400 }),
    );

    const error = await provider().generateText(request).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(AiGatewayError);
    expect(error).toMatchObject({ code: "AI_PROVIDER_ERROR" });
    expect((error as Error).message).not.toContain(body);
    expect((error as Error).message).not.toContain(apiKey);
  });

  it("maps a timed-out request to AiGatewayError without the api key", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(new Error("missing signal"));
          return;
        }
        signal.addEventListener("abort", () => {
          reject(new Error(`aborted ${apiKey}`));
        });
      });
    });

    const error = await provider({ timeoutMs: 20 }).generateText(request).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: "AI_PROVIDER_ERROR" });
    expect((error as Error).message).not.toContain(apiKey);
  });

  it("does not log or echo the api key when the request fails", async () => {
    const logged: string[] = [];
    const sinks = ["log", "info", "warn", "error", "debug"] as const;
    for (const sink of sinks) {
      vi.spyOn(console, sink).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((item) => String(item)).join(" "));
      });
    }
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error(`network down ${apiKey}`));

    const error = await provider().generateText(request).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: "AI_PROVIDER_ERROR" });
    expect((error as Error).message).not.toContain(apiKey);
    expect(logged.join("\n")).not.toContain(apiKey);
  });

  it("lists model ids from GET /models and hides a list error body", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: "deepseek-v4.1-flash" }, { id: "glm-5.3" }] }), {
        status: 200,
      }),
    );

    await expect(provider().listModels()).resolves.toEqual([
      "deepseek-v4.1-flash",
      "glm-5.3",
    ]);
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://ai.reg.cloud/v1/models",
      expect.objectContaining({
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
        redirect: "error",
      }),
    );

    const secret = "SECRET-MODEL-LIST";
    fetchSpy.mockResolvedValue(new Response(secret, { status: 401 }));
    const error = await provider().listModels().then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ code: "AI_PROVIDER_ERROR" });
    expect((error as Error).message).not.toContain(secret);
    expect((error as Error).message).not.toContain(apiKey);
  });

  it("does not fetch a non-D3 class, including a direct adapter call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const secret = "pasted-document-secret";
    for (const dataClass of ["D0", "D1", "D2", "D4", "synthetic_fixture"] as const) {
      const error = await provider()
        .generateText({
          operationId: "blocked",
          dataClass,
          messages: [{ role: "user", content: secret }],
        })
        .then(
          () => null,
          (caught: unknown) => caught,
        );
      expect(error).toMatchObject({ code: "AI_DATA_POLICY_BLOCKED" });
      expect((error as Error).message).not.toContain(secret);
      expect((error as Error).message).not.toContain(apiKey);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    "http://ai.reg.cloud/v1",
    "https://evil.example/v1",
    "https://ai.reg.cloud.evil/v1",
    "https://user:pass@ai.reg.cloud/v1",
    "https://ai.reg.cloud/v1?token=secret",
    "https://ai.reg.cloud/v1#frag",
    "https://ai.reg.cloud:8443/v1",
    "https://ai.reg.cloud/v1/",
  ])("does not fetch an alternate base URL %s", async (baseUrl) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(provider({ baseUrl }).generateText(request)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: "VALIDATION_ERROR",
    });
    await expect(provider({ baseUrl }).listModels()).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
