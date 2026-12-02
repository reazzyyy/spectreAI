import { apiRequest, parseApiError, withListPage } from "@/shared/api";
import type {
  Document,
  DocumentListResponse,
  DocumentSearchResponse,
} from "../model/types";

/** GET /workspaces/:id/documents — content-visible workspace only. */
export function listWorkspaceDocuments(
  workspaceId: string,
  input?: { cursor?: string | null; limit?: number },
): Promise<DocumentListResponse> {
  return apiRequest<DocumentListResponse>(
    withListPage(
      `/workspaces/${encodeURIComponent(workspaceId)}/documents`,
      input,
    ),
    { method: "GET" },
  );
}

/**
 * GET /documents/:id/download as a Blob.
 * The caller decides whether to save or preview it. Bytes are not logged.
 */
export async function fetchDocumentBlob(documentId: string): Promise<Blob> {
  const response = await fetch(
    `/api/v1/documents/${encodeURIComponent(documentId)}/download`,
    { credentials: "same-origin", method: "GET" },
  );
  if (!response.ok) {
    throw await parseApiError(response);
  }
  return response.blob();
}

/** GET /documents/:id */
export function fetchDocument(documentId: string): Promise<Document> {
  return apiRequest<Document>(
    `/documents/${encodeURIComponent(documentId)}`,
    { method: "GET" },
  );
}

/**
 * POST multipart /workspaces/:id/documents field `files` (≤10, PDF/DOCX/TXT).
 * Uses FormData so the browser sets multipart boundary (no JSON Content-Type).
 */
export function uploadWorkspaceDocuments(
  workspaceId: string,
  files: File[],
): Promise<DocumentListResponse> {
  const body = new FormData();
  for (const file of files) {
    body.append("files", file);
  }
  return apiRequest<DocumentListResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}/documents`,
    { method: "POST", body },
  );
}

/** GET /workspaces/:id/search. `q` stays in the query string of this request only, not the page URL. */
export function searchWorkspaceDocuments(
  workspaceId: string,
  input: { q: string; cursor?: string | null; limit?: number },
): Promise<DocumentSearchResponse> {
  const params = new URLSearchParams();
  params.set("q", input.q);
  params.set("limit", String(input.limit ?? 20));
  if (input.cursor) {
    params.set("cursor", input.cursor);
  }
  return apiRequest<DocumentSearchResponse>(
    `/workspaces/${encodeURIComponent(workspaceId)}/search?${params.toString()}`,
  );
}
