import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AiGatewayError, RegCloudProvider } from "../src/index.js";
import {
  SYNTHETIC_FIXTURES,
  assertSyntheticFixtures,
  type SyntheticBenchmarkFixture,
} from "./fixtures.js";

const DEFAULT_BASE_URL = "https://ai.reg.cloud/v1";
const BENCHMARK_TIMEOUT_MS = 120_000;
const PREVIEW_CHARS = 80;

/**
 * ₽ per 1M tokens. Verify against the current Reg.cloud catalog before trusting a figure.
 * Snapshot 2026-11-26.
 */
const PRICE_RUB_PER_MILLION: Record<string, { input: number; output: number }> = {
  "deepseek-v4.1-flash": { input: 60, output: 105 },
  "glm-5.3": { input: 21.6, output: 72 },
  "qwen-3.8-27b": { input: 20, output: 210 },
  "qwen-3.8-flash-next": { input: 30, output: 90 },
};

const SHORTLIST = [
  "deepseek-v4.1-flash",
  "glm-5.3",
  "qwen-3.8-27b",
  "qwen-3.8-flash-next",
] as const;

export interface BenchmarkAuth {
  apiKey: string;
  baseUrl: string;
}

/** Missing key is a local config miss. The base URL falls back to Reg.cloud and is never logged with a secret. */
export function resolveBenchmarkAuth(
  env: NodeJS.ProcessEnv,
  fileText: string | null,
): BenchmarkAuth | null {
  const file = parseEnvFile(fileText);
  const apiKey = firstNonEmpty(env.REGCLOUD_API_KEY, file.REGCLOUD_API_KEY);
  if (apiKey === "") {
    return null;
  }
  const baseUrl = firstNonEmpty(env.REGCLOUD_BASE_URL, file.REGCLOUD_BASE_URL, DEFAULT_BASE_URL);
  return { apiKey, baseUrl };
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim() ?? "";
    if (trimmed !== "") {
      return trimmed;
    }
  }
  return "";
}

function parseEnvFile(fileText: string | null): Record<string, string> {
  const picked: Record<string, string> = {};
  if (fileText === null) {
    return picked;
  }
  for (const raw of fileText.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    if (key !== "REGCLOUD_API_KEY" && key !== "REGCLOUD_BASE_URL") {
      continue;
    }
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (value !== "") {
      picked[key] = value;
    }
  }
  return picked;
}

function userArgs(): string[] {
  const script = fileURLToPath(import.meta.url);
  return process.argv.slice(2).filter((arg) => {
    try {
      return resolve(arg) !== resolve(script);
    } catch {
      return true;
    }
  });
}

/**
 * QR2-S01 blocks a live external run while fixtures stay `synthetic_fixture`.
 * A separate owner approval in QR2-S08 is required before any network call,
 * including `listModels`. Fixtures are not reclassified as D3.
 */
export function benchmarkStartupRefusal(
  fixtures: readonly { dataClass: string }[],
): "SYNTHETIC_FIXTURE_REQUIRED" | "EXTERNAL_SYNTHETIC_BENCHMARK_NOT_APPROVED" | null {
  try {
    assertSyntheticFixtures(fixtures as readonly SyntheticBenchmarkFixture[]);
  } catch {
    return "SYNTHETIC_FIXTURE_REQUIRED";
  }
  if (fixtures.some((fixture) => fixture.dataClass === "synthetic_fixture")) {
    return "EXTERNAL_SYNTHETIC_BENCHMARK_NOT_APPROVED";
  }
  return null;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return import.meta.url === pathToFileURL(resolve(entry)).href;
}

export async function runBenchmark(): Promise<number> {
  const refusal = benchmarkStartupRefusal(SYNTHETIC_FIXTURES);
  if (refusal === "SYNTHETIC_FIXTURE_REQUIRED") {
    console.error("benchmark refused: fixtures must be synthetic_fixture");
    return 2;
  }
  if (refusal === "EXTERNAL_SYNTHETIC_BENCHMARK_NOT_APPROVED") {
    console.error(
      "benchmark refused: external synthetic_fixture calls are not approved until QR2-S08",
    );
    return 2;
  }

  if (userArgs().length > 0) {
    console.error("benchmark does not accept arguments");
    return 2;
  }

  const envPath = fileURLToPath(new URL("../../../.env", import.meta.url));
  const fileText = existsSync(envPath) ? readFileSync(envPath, "utf8") : null;
  const auth = resolveBenchmarkAuth(process.env, fileText);
  if (!auth) {
    console.error(
      "Set REGCLOUD_API_KEY in the environment or the repo .env. This benchmark is synthetic/test only.",
    );
    return 2;
  }

  let host = "invalid-base-url";
  try {
    const url = new URL(auth.baseUrl);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username !== "" ||
      url.password !== ""
    ) {
      throw new Error("rejected-base-url");
    }
    host = url.host;
  } catch {
    console.error("REGCLOUD_BASE_URL must be an http(s) URL without userinfo");
    return 2;
  }

  console.log(`host: ${host}`);
  console.log("prices: verify against the current Reg.cloud catalog (snapshot 2026-11-26)");

  const probe = new RegCloudProvider({
    baseUrl: auth.baseUrl,
    apiKey: auth.apiKey,
    modelId: SHORTLIST[0],
    timeoutMs: BENCHMARK_TIMEOUT_MS,
  });

  let listed: readonly string[];
  try {
    listed = await probe.listModels();
  } catch (error) {
    console.error(error instanceof AiGatewayError ? error.code : "AI_PROVIDER_ERROR");
    return 1;
  }

  console.log("models:");
  for (const id of listed) {
    console.log(printableModelId(id));
  }

  const rows: string[] = [];
  let failed = false;
  for (const modelId of SHORTLIST) {
    if (!listed.includes(modelId)) {
      console.log(`note: ${modelId} is not in the catalog list; the call still runs`);
    }
    const provider = new RegCloudProvider({
      baseUrl: auth.baseUrl,
      apiKey: auth.apiKey,
      modelId,
      timeoutMs: BENCHMARK_TIMEOUT_MS,
    });
    let totalMs = 0;
    let totalIn = 0;
    let totalOut = 0;
    let totalRub = 0;
    let complete = true;
    for (const fixture of SYNTHETIC_FIXTURES) {
      const started = performance.now();
      try {
        const result = await provider.generateText({
          operationId: `benchmark-${modelId}-${fixture.id}`,
          dataClass: fixture.dataClass,
          messages: fixture.messages,
        });
        const latencyMs = Math.round(performance.now() - started);
        totalMs += latencyMs;
        totalIn += result.usage.inputTokens;
        totalOut += result.usage.outputTokens;
        const rub = estimateRub(modelId, result.usage.inputTokens, result.usage.outputTokens);
        if (rub === null) {
          complete = false;
        } else {
          totalRub += rub;
        }
        rows.push(
          formatRow(
            modelId,
            fixture.id,
            String(latencyMs),
            String(result.usage.inputTokens),
            String(result.usage.outputTokens),
            rub === null ? "n/a" : rub.toFixed(6),
            preview(result.text),
          ),
        );
      } catch (error) {
        failed = true;
        complete = false;
        const latencyMs = Math.round(performance.now() - started);
        totalMs += latencyMs;
        const code = error instanceof AiGatewayError ? error.code : "AI_PROVIDER_ERROR";
        rows.push(formatRow(modelId, fixture.id, String(latencyMs), "-", "-", "-", code));
      }
    }
    rows.push(
      formatRow(
        modelId,
        "TOTAL",
        String(totalMs),
        String(totalIn),
        String(totalOut),
        complete ? totalRub.toFixed(6) : "n/a",
        "",
      ),
    );
  }

  console.log(formatRow("model", "fixture", "ms", "in", "out", "rub", "preview"));
  for (const row of rows) {
    console.log(row);
  }
  return failed ? 1 : 0;
}

function estimateRub(modelId: string, inputTokens: number, outputTokens: number): number | null {
  const price = PRICE_RUB_PER_MILLION[modelId];
  if (!price) {
    return null;
  }
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

function preview(text: string): string {
  const flat = text.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  if (flat.length <= PREVIEW_CHARS) {
    return flat;
  }
  return `${flat.slice(0, PREVIEW_CHARS)}…`;
}

function printableModelId(id: string): string {
  return /^[A-Za-z0-9._:/-]+$/.test(id) ? id : "[skipped]";
}

function formatRow(
  model: string,
  fixture: string,
  ms: string,
  input: string,
  output: string,
  rub: string,
  previewText: string,
): string {
  return [model, fixture, ms, input, output, rub, previewText].join("\t");
}

if (isDirectRun()) {
  runBenchmark()
    .then((code) => {
      if (code !== 0) {
        process.exit(code);
      }
    })
    .catch(() => {
      console.error("AI_PROVIDER_ERROR");
      process.exit(1);
    });
}
