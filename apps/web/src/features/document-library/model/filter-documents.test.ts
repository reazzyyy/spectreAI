import { describe, expect, it } from "vitest";
import type { Document } from "@/entities/document";
import { filterDocuments } from "./filter-documents";

function document(patch: Partial<Document> & Pick<Document, "id">): Document {
  return {
    organizationId: "org",
    workspaceId: "ws",
    title: "Договор",
    status: "ready",
    originalFileName: "contract.pdf",
    mimeType: "application/pdf",
    byteSize: 1200,
    checksumSha256: "abc",
    uploadedByUserId: "user-1",
    createdAt: "2026-10-27T09:00:00.000Z",
    updatedAt: "2026-10-27T09:00:00.000Z",
    ...patch,
  };
}

const filters = {
  query: "",
  format: "all" as const,
  status: "all" as const,
  author: "all" as const,
  day: "",
  textHitIds: new Set<string>(),
  currentUserId: "user-1",
};

describe("filterDocuments", () => {
  const rows = [
    document({ id: "a", title: "Поставка", originalFileName: "supply.pdf" }),
    document({
      id: "b",
      title: "Протокол",
      originalFileName: "notes.txt",
      status: "processing",
      uploadedByUserId: "user-2",
    }),
  ];

  it("matches a title and a full-text hit that is not in the name", () => {
    expect(filterDocuments(rows, { ...filters, query: "поставка" }).map((row) => row.id)).toEqual([
      "a",
    ]);
    expect(
      filterDocuments(rows, {
        ...filters,
        query: "неустойка",
        textHitIds: new Set(["b"]),
      }).map((row) => row.id),
    ).toEqual(["b"]);
  });

  it("keeps format, status and author constraints", () => {
    expect(
      filterDocuments(rows, { ...filters, format: "txt", status: "processing", author: "other" }).map(
        (row) => row.id,
      ),
    ).toEqual(["b"]);
  });

  it("does not invent OCR or partial rows", () => {
    expect(filterDocuments(rows, { ...filters, status: "ocr" })).toEqual([]);
    expect(filterDocuments(rows, { ...filters, status: "partial" })).toEqual([]);
  });
});
