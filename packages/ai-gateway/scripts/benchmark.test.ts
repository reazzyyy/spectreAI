import { afterEach, describe, expect, it, vi } from "vitest";
import { SYNTHETIC_FIXTURES } from "./fixtures.js";
import { benchmarkStartupRefusal, resolveBenchmarkAuth, runBenchmark } from "./benchmark.js";

describe("benchmark auth", () => {
  it("returns null when the key is missing", () => {
    expect(resolveBenchmarkAuth({}, null)).toBeNull();
    expect(resolveBenchmarkAuth({}, "REGCLOUD_BASE_URL=https://ai.reg.cloud/v1\n")).toBeNull();
  });

  it("prefers the environment over the env file", () => {
    expect(
      resolveBenchmarkAuth(
        { REGCLOUD_API_KEY: "env-key", REGCLOUD_BASE_URL: "https://env.test/v1" },
        'REGCLOUD_API_KEY="file-key"\nREGCLOUD_BASE_URL=https://file.test/v1\n',
      ),
    ).toEqual({ apiKey: "env-key", baseUrl: "https://env.test/v1" });
  });

  it("fills a missing key from the env file and defaults the base URL", () => {
    expect(
      resolveBenchmarkAuth({}, '# note\nREGCLOUD_API_KEY="file-key"\nDATABASE_URL=postgres://secret\n'),
    ).toEqual({ apiKey: "file-key", baseUrl: "https://ai.reg.cloud/v1" });
  });
});

describe("benchmark network gate", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses synthetic_fixture before listModels or any other fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network"));
    expect(benchmarkStartupRefusal(SYNTHETIC_FIXTURES)).toBe(
      "EXTERNAL_SYNTHETIC_BENCHMARK_NOT_APPROVED",
    );
    expect(SYNTHETIC_FIXTURES.every((fixture) => fixture.dataClass === "synthetic_fixture")).toBe(
      true,
    );
    const code = await runBenchmark();
    expect(code).toBe(2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
