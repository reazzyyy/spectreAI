import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AiGateway,
  createGatewayFromEnv,
  formatApiAiRouting,
  formatWorkerAiRouting,
  RegCloudProvider,
  resolveAiRouting,
  type DataClass,
} from "./index.js";

const KEY = "test-key-not-real";
const EXTERNAL = {
  AI_EXECUTION_MODE: "external",
  AI_PROVIDER: "regcloud",
  REGCLOUD_API_KEY: KEY,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AI routing config", () => {
  it("keeps an empty config and a key-only config on synthetic", () => {
    expect(resolveAiRouting({})).toMatchObject({
      requestedMode: "synthetic",
      actualMode: "synthetic",
      actualProvider: "synthetic",
      diagnosticCode: "none",
    });
    const keyOnly = resolveAiRouting({ REGCLOUD_API_KEY: KEY });
    expect(keyOnly).toMatchObject({
      requestedMode: "synthetic",
      actualMode: "synthetic",
      diagnosticCode: "key_without_external_request",
    });
    expect(JSON.stringify(keyOnly)).not.toContain(KEY);
    expect(createGatewayFromEnv({ REGCLOUD_API_KEY: KEY }).providerId).toBe("synthetic");
  });

  it("stays synthetic when external mode is requested without a key and says why", () => {
    for (const env of [
      { AI_EXECUTION_MODE: "external" },
      { AI_PROVIDER: "regcloud" },
      { AI_EXECUTION_MODE: " EXTERNAL ", AI_PROVIDER: " RegCloud " },
      { AI_EXECUTION_MODE: "external", REGCLOUD_API_KEY: "   " },
    ]) {
      const routing = resolveAiRouting(env);
      expect(routing.requestedMode).toBe("external");
      expect(routing.actualMode).toBe("synthetic");
      expect(routing.diagnosticCode).toBe("external_request_without_key");
      expect(createGatewayFromEnv(env).providerId).toBe("synthetic");
      const line = formatApiAiRouting(routing);
      expect(line).toContain("reason=external mode was requested but REGCLOUD_API_KEY is empty");
      expect(line).toContain("Not the chat worker");
      expect(line).not.toContain("ChatJobProcessor");
    }
  });

  it("selects RegCloud only for a complete external opt-in", () => {
    for (const env of [
      { AI_EXECUTION_MODE: "external", REGCLOUD_API_KEY: KEY },
      { AI_PROVIDER: "regcloud", REGCLOUD_API_KEY: KEY },
      EXTERNAL,
    ]) {
      const routing = resolveAiRouting(env);
      expect(routing).toMatchObject({
        requestedMode: "external",
        actualMode: "external",
        actualProvider: "regcloud",
        diagnosticCode: "none",
      });
      const gateway = createGatewayFromEnv(env);
      expect(gateway.providerId).toBe("regcloud");
      expect(gateway.externalTransferEnabled).toBe(true);
      expect(gateway.routing.actualMode).toBe("external");
      expect(JSON.stringify(gateway.routing)).not.toContain(KEY);
    }
  });

  it("validates AI_EXECUTION_MODE and AI_PROVIDER separately", () => {
    expect(() => resolveAiRouting({ AI_EXECUTION_MODE: "regcloud", REGCLOUD_API_KEY: KEY })).toThrow(
      expect.objectContaining({ code: "AI_CONFIG_INVALID", message: "AI_CONFIG_INVALID" }),
    );
    expect(() => resolveAiRouting({ AI_PROVIDER: "external", REGCLOUD_API_KEY: KEY })).toThrow(
      expect.objectContaining({ code: "AI_CONFIG_INVALID" }),
    );
    expect(() =>
      resolveAiRouting({ AI_EXECUTION_MODE: "synthetic", AI_PROVIDER: "regcloud", REGCLOUD_API_KEY: KEY }),
    ).toThrow(expect.objectContaining({ code: "AI_CONFIG_INVALID" }));
    expect(() =>
      resolveAiRouting({ AI_EXECUTION_MODE: "external", AI_PROVIDER: "synthetic", REGCLOUD_API_KEY: KEY }),
    ).toThrow(expect.objectContaining({ code: "AI_CONFIG_INVALID" }));
    expect(() => resolveAiRouting({ AI_EXECUTION_MODE: "externl", REGCLOUD_API_KEY: KEY })).toThrow(
      expect.objectContaining({ code: "AI_CONFIG_INVALID" }),
    );
    expect(() => resolveAiRouting({ AI_PROVIDER: "openai", REGCLOUD_API_KEY: KEY })).toThrow(
      expect.objectContaining({ code: "AI_CONFIG_INVALID" }),
    );
    expect(() => resolveAiRouting({ AI_PROVIDER: "selectel", REGCLOUD_API_KEY: KEY })).toThrow(
      expect.objectContaining({ code: "AI_CONFIG_INVALID" }),
    );
  });

  it("rejects an alternate base URL or a model id with spaces, without echoing them", () => {
    const evil = "http://evil.example/v1";
    expect(() =>
      createGatewayFromEnv({ ...EXTERNAL, REGCLOUD_BASE_URL: evil }),
    ).toThrow(expect.objectContaining({ code: "AI_CONFIG_INVALID", message: "AI_CONFIG_INVALID" }));
    try {
      resolveAiRouting({ REGCLOUD_BASE_URL: evil });
    } catch (error) {
      expect((error as Error).message).not.toContain("evil.example");
      expect((error as Error).message).not.toContain(KEY);
    }
    expect(() => resolveAiRouting({ REGCLOUD_MODEL_ID: "deep seek" })).toThrow(
      expect.objectContaining({ code: "AI_CONFIG_INVALID" }),
    );
    expect(
      createGatewayFromEnv({ ...EXTERNAL, REGCLOUD_BASE_URL: "https://ai.reg.cloud/v1" }).providerId,
    ).toBe("regcloud");
  });

  it("does not let a later env change the gateway that was already built", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "pong" } }],
          usage: { prompt_tokens: 2, completion_tokens: 1 },
        }),
        { status: 200 },
      ),
    );
    const gateway = createGatewayFromEnv(EXTERNAL);
    const result = await gateway.generateText({
      operationId: "bound",
      dataClass: "D3",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.providerId).toBe("regcloud");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const synthetic = createGatewayFromEnv({});
    const previousMode = process.env.AI_EXECUTION_MODE;
    const previousKey = process.env.REGCLOUD_API_KEY;
    process.env.AI_EXECUTION_MODE = "external";
    process.env.REGCLOUD_API_KEY = KEY;
    try {
      const stayed = await synthetic.generateText({
        operationId: "stay",
        dataClass: "D3",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(stayed.providerId).toBe("synthetic");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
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
    }
  });
});

describe("transfer policy on the assembled gateway", () => {
  it("sends only D3 to RegCloud and keeps other known classes in-process", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "pong" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
        { status: 200 },
      ),
    );
    const external = createGatewayFromEnv(EXTERNAL);
    const synthetic = createGatewayFromEnv({});
    const classes: DataClass[] = ["D0", "D1", "D2", "D3", "D4", "synthetic_fixture"];

    for (const dataClass of classes) {
      const body = {
        operationId: `op-${dataClass}`,
        dataClass,
        messages: [{ role: "user" as const, content: `text-${dataClass}` }],
      };
      if (dataClass === "D3") {
        const result = await external.generateText(body);
        expect(result.providerId).toBe("regcloud");
      } else {
        await expect(external.generateText(body)).rejects.toMatchObject({
          code: "AI_DATA_POLICY_BLOCKED",
          message: "AI_DATA_POLICY_BLOCKED",
        });
      }
      const local = await synthetic.generateText(body);
      expect(local.providerId).toBe("synthetic");
      expect(local.synthetic).toBe(true);
    }

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await expect(
      external.generateText({
        operationId: "spoof",
        dataClass: "client_document" as "D3",
        messages: [{ role: "user", content: "secret-body" }],
      }),
    ).rejects.toMatchObject({ code: "AI_DATA_POLICY_BLOCKED" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("does not call a direct RegCloud adapter for synthetic_fixture", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const provider = new RegCloudProvider({
      baseUrl: "https://ai.reg.cloud/v1",
      apiKey: KEY,
      modelId: "deepseek-v4.1-flash",
    });
    await expect(
      provider.generateText({
        operationId: "fixture",
        dataClass: "synthetic_fixture",
        messages: [{ role: "user", content: "synthetic_fixture secret" }],
      }),
    ).rejects.toMatchObject({ code: "AI_DATA_POLICY_BLOCKED", message: "AI_DATA_POLICY_BLOCKED" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("routing diagnostics", () => {
  it("keeps the worker line distinct from the API line and free of secrets", () => {
    const routing = resolveAiRouting(EXTERNAL);
    const apiLine = formatApiAiRouting(routing);
    const workerLine = formatWorkerAiRouting(routing, "synthetic");
    expect(apiLine).toContain("actual=external");
    expect(apiLine).toContain("Not the chat worker");
    expect(workerLine).toContain("ChatJobProcessor route=synthetic");
    expect(workerLine).toContain("Not the API gateway");
    expect(workerLine).not.toContain("actual=external");
    expect(apiLine).not.toContain(KEY);
    expect(workerLine).not.toContain(KEY);
  });
});
