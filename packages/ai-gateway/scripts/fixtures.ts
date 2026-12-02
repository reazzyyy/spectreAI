import type { GenerateTextMessage } from "../src/index.js";

/** Hardcoded benchmark prompt. `synthetic_fixture` is the harness marker, not a client class. */
export interface SyntheticBenchmarkFixture {
  id: string;
  dataClass: "synthetic_fixture";
  messages: readonly GenerateTextMessage[];
}

/**
 * Synthetic prompts only. No case text, names, or documents.
 * The benchmark refuses to run if a fixture drops the marker.
 */
export const SYNTHETIC_FIXTURES: readonly SyntheticBenchmarkFixture[] = [
  {
    id: "marker-pong",
    dataClass: "synthetic_fixture",
    messages: [
      {
        role: "user",
        content: "synthetic_fixture: reply with exactly the word pong and nothing else.",
      },
    ],
  },
  {
    id: "marker-digit",
    dataClass: "synthetic_fixture",
    messages: [
      {
        role: "user",
        content: "synthetic_fixture: what is 2+2? Reply with one digit and nothing else.",
      },
    ],
  },
];

/** Fails closed before any network call when a fixture is not a synthetic marker. */
export function assertSyntheticFixtures(fixtures: readonly SyntheticBenchmarkFixture[]): void {
  if (fixtures.length === 0) {
    throw new Error("SYNTHETIC_FIXTURE_REQUIRED");
  }
  for (const fixture of fixtures) {
    if (fixture.dataClass !== "synthetic_fixture" || fixture.messages.length === 0) {
      throw new Error("SYNTHETIC_FIXTURE_REQUIRED");
    }
    for (const message of fixture.messages) {
      if (!message.content.includes("synthetic_fixture")) {
        throw new Error("SYNTHETIC_FIXTURE_REQUIRED");
      }
    }
  }
}
