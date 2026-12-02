import { describe, expect, it } from "vitest";
import {
  SYNTHETIC_FIXTURES,
  assertSyntheticFixtures,
  type SyntheticBenchmarkFixture,
} from "./fixtures.js";

describe("benchmark fixtures", () => {
  it("accepts the shipped synthetic fixtures", () => {
    expect(() => assertSyntheticFixtures(SYNTHETIC_FIXTURES)).not.toThrow();
    for (const fixture of SYNTHETIC_FIXTURES) {
      expect(fixture.dataClass).toBe("synthetic_fixture");
    }
  });

  it("rejects a fixture that is not marked synthetic_fixture", () => {
    const unmarked = [
      {
        id: "unmarked",
        dataClass: "D3",
        messages: [{ role: "user", content: "not a harness marker" }],
      },
    ] as unknown as readonly SyntheticBenchmarkFixture[];

    expect(() => assertSyntheticFixtures(unmarked)).toThrow("SYNTHETIC_FIXTURE_REQUIRED");
  });

  it("rejects a synthetic class whose text dropped the marker", () => {
    const unmarked: readonly SyntheticBenchmarkFixture[] = [
      {
        id: "dropped-marker",
        dataClass: "synthetic_fixture",
        messages: [{ role: "user", content: "plain instruction" }],
      },
    ];

    expect(() => assertSyntheticFixtures(unmarked)).toThrow("SYNTHETIC_FIXTURE_REQUIRED");
  });
});
