import { queryOptions } from "@tanstack/react-query";
import { listInfiniteOptions } from "@/shared/api";
import { listWorkspaceDocuments, searchWorkspaceDocuments } from "./document-api";

/** Query key + options for GET /workspaces/:id/documents. */
export function workspaceDocumentsQueryOptions(workspaceId: string) {
  return queryOptions({
    queryKey: ["documents", "workspace", workspaceId] as const,
    queryFn: () => listWorkspaceDocuments(workspaceId),
    enabled: workspaceId.length > 0,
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
