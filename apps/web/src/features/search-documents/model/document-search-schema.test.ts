import { describe, expect, it } from "vitest";
import { documentSearchSchema } from "./document-search-schema";

describe("documentSearchSchema", () => {
  it("accepts a short query", () => {
    expect(documentSearchSchema.safeParse({ q: "договор" }).success).toBe(true);
  });

  it("rejects a blank query", () => {
    const parsed = documentSearchSchema.safeParse({ q: "   " });
    expect(parsed.success).toBe(false);
  });

  it("rejects a query longer than 512 characters", () => {
    const parsed = documentSearchSchema.safeParse({ q: "д".repeat(513) });
    expect(parsed.success).toBe(false);
  });

  it("rejects a NUL character", () => {
    const parsed = documentSearchSchema.safeParse({ q: "договор\0" });
    expect(parsed.success).toBe(false);
  });
});
