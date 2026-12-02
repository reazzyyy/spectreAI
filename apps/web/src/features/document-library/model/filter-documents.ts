import type { Document } from "@/entities/document";

export type DocumentFormatFilter = "all" | "pdf" | "docx" | "txt" | "other";
export type DocumentStatusFilter =
  | "all"
  | "ready"
  | "processing"
  | "error"
  | "ocr"
  | "partial";
export type DocumentAuthorFilter = "all" | "self" | "other";

export interface DocumentLibraryFilters {
  query: string;
  format: DocumentFormatFilter;
  status: DocumentStatusFilter;
  author: DocumentAuthorFilter;
  /** Calendar day `YYYY-MM-DD`, or empty for every date. */
  day: string;
  /** Document ids returned by full-text search for `query`. */
  textHitIds: ReadonlySet<string>;
  currentUserId: string | null;
}

export function documentFormat(fileName: string): Exclude<DocumentFormatFilter, "all"> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".txt")) return "txt";
  return "other";
}

export function documentStatusGroup(status: string): DocumentStatusFilter {
  if (status === "ready") return "ready";
  if (status === "processing_failed") return "error";
  if (status === "uploading" || status === "uploaded" || status === "processing") {
    return "processing";
  }
  return "all";
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} Б`;
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function formatDocumentDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

/** Local calendar day, used as the date-filter value. */
export function documentDayKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function documentAuthorKind(
  uploadedByUserId: string,
  currentUserId: string | null,
): Exclude<DocumentAuthorFilter, "all"> {
  return currentUserId !== null && uploadedByUserId === currentUserId
    ? "self"
    : "other";
}

export function documentAuthorLabel(
  uploadedByUserId: string,
  currentUserId: string | null,
): string {
  return documentAuthorKind(uploadedByUserId, currentUserId) === "self"
    ? "Вы"
    : "Участник";
}

/**
 * Client filter over the loaded page.
 * A non-empty query matches the title, the file name, or a full-text hit id.
 * Status groups `ocr` and `partial` match nothing until the API has those statuses.
 */
export function filterDocuments(
  documents: readonly Document[],
  filters: DocumentLibraryFilters,
): Document[] {
  const query = filters.query.trim().toLowerCase();
  return documents.filter((document) => {
    if (
      filters.format !== "all" &&
      documentFormat(document.originalFileName) !== filters.format
    ) {
      return false;
    }
    if (
      filters.status !== "all" &&
      documentStatusGroup(document.status) !== filters.status
    ) {
      return false;
    }
    if (
      filters.author !== "all" &&
      documentAuthorKind(document.uploadedByUserId, filters.currentUserId) !==
        filters.author
    ) {
      return false;
    }
    if (filters.day && documentDayKey(document.createdAt) !== filters.day) {
      return false;
    }
    if (!query) return true;
    const name = `${document.title} ${document.originalFileName}`.toLowerCase();
    return name.includes(query) || filters.textHitIds.has(document.id);
  });
}
