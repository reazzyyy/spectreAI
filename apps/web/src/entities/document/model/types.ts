/** Document metadata DTO from Nest (Phase 3 thin; no storageKey). */
export interface Document {
  id: string;
  organizationId: string;
  workspaceId: string;
  title: string;
  status: string;
  originalFileName: string;
  mimeType: string;
  byteSize: number;
  checksumSha256: string;
  uploadedByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentListResponse {
  items: Document[];
  /** Opaque cursor (D-026); null when no further page. */
  nextCursor?: string | null;
}

/** One ranked hit from GET /workspaces/:id/search. No storage key and no full text. */
export interface DocumentSearchHit {
  documentId: string;
  documentVersionId: string;
  title: string;
  snippet: string;
  rank: number;
  createdAt: string;
}

export interface DocumentSearchResponse {
  items: DocumentSearchHit[];
  nextCursor?: string | null;
}
