import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  AI_JOB_STATUSES,
  AiGateway,
  AiGatewayError,
  createGatewayFromEnv,
  RegCloudProvider,
  type GenerateTextRequest,
} from "./index.js";

const syntheticRequest: GenerateTextRequest = {
  operationId: "op-1",
  dataClass: "synthetic_fixture",
  messages: [{ role: "user", content: "synthetic-fixture" }],
};

describe("SyntheticAIProvider", () => {
  it("returns a deterministic synthetic result without calling the network", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const gateway = new AiGateway();

    const result = await gateway.generateText(syntheticRequest);

    expect(gateway.providerId).toBe("synthetic");
    expect(result).toEqual({
      text: "synthetic:op-1:17",
      providerId: "synthetic",
      modelId: "synthetic-echo",
      synthetic: true,
      usage: { inputTokens: 17, outputTokens: "synthetic:op-1:17".length },
      cost: { amount: "0", currency: "RUB" },
    });
    expect(result.text).not.toContain("synthetic-fixture");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("rejects a class the server does not define", async () => {
    const gateway = new AiGateway();

    await expect(
      gateway.generateText({
        ...syntheticRequest,
        dataClass: "client_document" as "D3",
      }),
    ).rejects.toMatchObject({
      name: "AiGatewayError",
      code: "AI_DATA_POLICY_BLOCKED",
    });
  });

  it("rejects an unregistered adapter even when its providerId says regcloud", async () => {
    let called = false;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const unregistered = {
      providerId: "regcloud",
      async generateText() {
        called = true;
        return {
          text: "should-not-run",
          providerId: "regcloud",
          modelId: "gpt-test",
          synthetic: false,
          usage: { inputTokens: 3, outputTokens: 2 },
          cost: null,
        };
      },
    };

    expect(() => new AiGateway(unregistered as never)).toThrow(
      expect.objectContaining({ code: "AI_PROVIDER_NOT_ALLOWED" }),
    );
    expect(called).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("keeps a synthetic instance synthetic after env later asks for external", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const previousMode = process.env.AI_EXECUTION_MODE;
    const previousKey = process.env.REGCLOUD_API_KEY;
    const gateway = new AiGateway();
    process.env.AI_EXECUTION_MODE = "external";
    process.env.REGCLOUD_API_KEY = "late-key";

    try {
      const result = await gateway.generateText({
        operationId: "chat-env",
        dataClass: "D3",
        messages: [{ role: "user", content: "hello" }],
      });
      expect(result.synthetic).toBe(true);
      expect(result.providerId).toBe("synthetic");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      if (previousMode === undefined) {
        delete process.env.AI_EXECUTION_MODE;
      } else {
        process.env.AI_EXECUTION_MODE = previousMode;
      }
      if (previousKey === undefined) {
        delete process.env.REGCLOUD_API_KEY;
      } else {
        process.env.REGCLOUD_API_KEY = previousKey;
      }
      fetchSpy.mockRestore();
    }
  });

  it("runs D3 chat text in-process when no external provider is configured", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const gateway = new AiGateway();

    const result = await gateway.generateText({
      operationId: "chat-2",
      dataClass: "D3",
      messages: [{ role: "user", content: "hello" }],
    });

    expect(result.synthetic).toBe(true);
    expect(result.text).toBe("synthetic:chat-2:5");
    expect(result.text).not.toContain("hello");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("rejects an incomplete synthetic request", async () => {
    const gateway = new AiGateway();

    await expect(
      gateway.generateText({ ...syntheticRequest, operationId: "  ", messages: [] }),
    ).rejects.toBeInstanceOf(AiGatewayError);
  });

  it("calls RegCloud when the gateway is built with RegCloudProvider", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "pong" } }],
          usage: { prompt_tokens: 11, completion_tokens: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const gateway = new AiGateway(
      new RegCloudProvider({
        baseUrl: "https://ai.reg.cloud/v1",
        apiKey: "sk-regcloud-test-key",
        modelId: "deepseek-v4.1-flash",
      }),
    );

    const result = await gateway.generateText({
      operationId: "op-regcloud",
      dataClass: "D3",
      messages: [{ role: "user", content: "ping" }],
    });

    expect(result.providerId).toBe("regcloud");
    expect(result.modelId).toBe("deepseek-v4.1-flash");
    expect(result.synthetic).toBe(false);
    expect(result.usage).toEqual({ inputTokens: 11, outputTokens: 1 });
    expect(result.cost).toEqual({ amount: "0.00076500", currency: "RUB" });
    expect(fetchSpy).toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("createGatewayFromEnv", () => {
  it("returns synthetic by default", () => {
    expect(createGatewayFromEnv({}).providerId).toBe("synthetic");
    expect(createGatewayFromEnv({}).externalTransferEnabled).toBe(false);
  });

  it("stays synthetic when only a key is set without external mode", () => {
    expect(createGatewayFromEnv({ REGCLOUD_API_KEY: "k" }).providerId).toBe("synthetic");
  });

  it("stays synthetic when external mode is set without a key", () => {
    expect(
      createGatewayFromEnv({ AI_EXECUTION_MODE: "external" }).providerId,
    ).toBe("synthetic");
  });

  it("returns regcloud when a key and external mode are both set", () => {
    const gateway = createGatewayFromEnv({
      REGCLOUD_API_KEY: "k",
      AI_EXECUTION_MODE: "external",
    });
    expect(gateway.providerId).toBe("regcloud");
    expect(gateway.externalTransferEnabled).toBe(true);
  });
});

describe("AI job statuses", () => {
  it("uses only the confirmed D-011 statuses", () => {
    expect([...AI_JOB_STATUSES]).toEqual([
      "queued",
      "running",
      "succeeded",
      "failed",
      "cancelled",
      "timed_out",
    ]);
    expect(AI_JOB_STATUSES).not.toContain("completed");
    expect(AI_JOB_STATUSES).not.toContain("retry_wait");
  });
});

describe("package dependencies", () => {
  it("does not depend on an external model SDK", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { dependencies?: Record<string, string> };

    expect(manifest.dependencies ?? {}).not.toHaveProperty("openai");
  });
});
