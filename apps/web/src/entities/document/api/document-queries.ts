import { queryOptions } from "@tanstack/react-query";
import { listInfiniteOptions } from "@/shared/api";
import {
  fetchDocument,
  listWorkspaceDocuments,
  searchWorkspaceDocuments,
} from "./document-api";

/** Shared cache key for the workspace document list (single page and infinite). */
export function workspaceDocumentsQueryKey(workspaceId: string) {
  return ["documents", "workspace", workspaceId] as const;
}

/** Query key + options for the first page of GET /workspaces/:id/documents. */
export function workspaceDocumentsQueryOptions(workspaceId: string) {
  return queryOptions({
    queryKey: workspaceDocumentsQueryKey(workspaceId),
    queryFn: () => listWorkspaceDocuments(workspaceId),
    enabled: workspaceId.length > 0,
  });
}

/** All loaded pages of GET /workspaces/:id/documents. */
export function workspaceDocumentsInfiniteOptions(workspaceId: string) {
  return listInfiniteOptions(
    [...workspaceDocumentsQueryKey(workspaceId), "pages"] as const,
    (cursor) => listWorkspaceDocuments(workspaceId, { cursor }),
    workspaceId.length > 0,
  );
}

/** GET /documents/:id */
export function documentQueryOptions(documentId: string) {
  return queryOptions({
    queryKey: ["documents", "one", documentId] as const,
    queryFn: () => fetchDocument(documentId),
    enabled: documentId.length > 0,
  });
}

/** Pages of GET /workspaces/:id/search. Disabled until the form submits a query. */
export function workspaceSearchQueryOptions(workspaceId: string, q: string) {
  return listInfiniteOptions(
    ["documents", "search", workspaceId, q] as const,
    (cursor) => searchWorkspaceDocuments(workspaceId, { q, cursor, limit: 20 }),
    workspaceId.length > 0 && q.length > 0,
  );
}
