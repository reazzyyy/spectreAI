import { describe, expect, it } from "vitest";
import { resolveBenchmarkAuth } from "./benchmark.js";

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
