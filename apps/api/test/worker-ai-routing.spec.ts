import { formatApiAiRouting, formatWorkerAiRouting, resolveAiRouting } from "@spectre/ai-gateway";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkerChatProcessor, startAiJobsWorker } from "../src/worker/start-ai-jobs-worker.js";

const KEY = "test-key-not-real";

const saved = {
  AI_EXECUTION_MODE: process.env.AI_EXECUTION_MODE,
  AI_PROVIDER: process.env.AI_PROVIDER,
  REGCLOUD_API_KEY: process.env.REGCLOUD_API_KEY,
  REGCLOUD_BASE_URL: process.env.REGCLOUD_BASE_URL,
};

function restoreEnv(): void {
  for (const name of Object.keys(saved) as (keyof typeof saved)[]) {
    const value = saved[name];
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
}

describe("worker AI routing", () => {
  afterEach(() => {
    restoreEnv();
  });

  it("keeps ChatJobProcessor synthetic when the external opt-in is valid", () => {
    const env = {
      AI_EXECUTION_MODE: "external",
      AI_PROVIDER: "regcloud",
      REGCLOUD_API_KEY: KEY,
    };
    const routing = resolveAiRouting(env);
    expect(routing.actualMode).toBe("external");
    expect(routing.actualProvider).toBe("regcloud");
    const chat = createWorkerChatProcessor();
    expect(chat.routeProviderId).toBe("synthetic");
    const workerLine = formatWorkerAiRouting(routing, chat.routeProviderId);
    const apiLine = formatApiAiRouting(routing);
    expect(workerLine).toContain("ChatJobProcessor route=synthetic");
    expect(workerLine).toContain("Not the API gateway");
    expect(apiLine).toContain("actual=external");
    expect(apiLine).toContain("Not the chat worker");
    expect(workerLine).not.toContain(KEY);
    expect(apiLine).not.toContain(KEY);
    expect(workerLine).not.toContain("API gateway actual=");
  });

  it("does not start the worker when AI config is invalid", async () => {
    process.env.AI_PROVIDER = "openai";
    process.env.REGCLOUD_API_KEY = KEY;
    await expect(
      startAiJobsWorker({ redisUrl: "redis://127.0.0.1:1" }),
    ).rejects.toMatchObject({
      code: "AI_CONFIG_INVALID",
      message: "AI_CONFIG_INVALID",
    });
  });
});
