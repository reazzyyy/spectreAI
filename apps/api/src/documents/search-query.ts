import { Prisma, type PrismaTxClient } from "@spectre/db";

/** Workspace search page size (docs/35). Document list keeps its own limit. */
export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;
const SEARCH_MAX_QUERY_CHARS = 512;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Headline options from docs/35. StartSel/StopSel are empty so the snippet
 * is plain text: the JSON client must not have to treat it as HTML.
 */
const HEADLINE_OPTIONS =
  "MaxWords=40, MinWords=15, MaxFragments=3, StartSel=\"\", StopSel=\"\", FragmentDelimiter= …";

export interface SearchCursor {
  /** Exact `real` text from PostgreSQL, so the next page compares the same value. */
  rank: string;
  createdAt: Date;
  id: string;
}

export interface SearchHit {
  documentId: string;
  documentVersionId: string;
  title: string;
  snippet: string;
  rank: number;
  createdAt: Date;
  /** Not part of the HTTP body. Used only to build the next cursor. */
  rankText: string;
}

/**
 * `q` is required, 1…512 characters, and must not contain NUL.
 * Blank space is not a query. The caller turns a failure into 422.
 */
export function isSearchQuery(raw: string | undefined): raw is string {
  return (
    typeof raw === "string" &&
    raw.length >= 1 &&
    raw.length <= SEARCH_MAX_QUERY_CHARS &&
    !raw.includes("\0") &&
    raw.trim().length > 0
  );
}

export function parseSearchLimit(raw: string | undefined): number {
  const n = raw ? Number(raw) : SEARCH_DEFAULT_LIMIT;
  if (!Number.isFinite(n) || n < 1) {
    return SEARCH_DEFAULT_LIMIT;
  }
  return Math.min(Math.floor(n), SEARCH_MAX_LIMIT);
}

/** Opaque cursor `{ r, t, i }`. A bad cursor is ignored, same as other lists. */
export function encodeSearchCursor(cursor: SearchCursor): string {
  return Buffer.from(
    JSON.stringify({ r: cursor.rank, t: cursor.createdAt.toISOString(), i: cursor.id }),
    "utf8",
  ).toString("base64url");
}

export function decodeSearchCursor(raw: string | undefined): SearchCursor | undefined {
  if (!raw || raw.trim() === "") {
    return undefined;
  }
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      r?: unknown;
      t?: unknown;
      i?: unknown;
    };
    if (typeof parsed.r !== "string" || typeof parsed.t !== "string" || typeof parsed.i !== "string") {
      return undefined;
    }
    if (!UUID_RE.test(parsed.i) || !Number.isFinite(Number(parsed.r))) {
      return undefined;
    }
    const createdAt = new Date(parsed.t);
    if (Number.isNaN(createdAt.getTime())) {
      return undefined;
    }
    return { rank: parsed.r, createdAt, id: parsed.i };
  } catch {
    return undefined;
  }
}

/**
 * One statement filters the tenant, the workspace, content read, the current
 * published version, and the query (D-032, D-033). `q` is a bound parameter.
 * Returns null when this actor cannot read the workspace, so the caller can
 * answer 404 without a second lookup after the hits are in memory.
 */
export async function searchWorkspaceDocuments(
  tx: PrismaTxClient,
  input: {
    organizationId: string;
    userId: string;
    workspaceId: string;
    query: string;
    limit: number;
    cursor?: SearchCursor;
  },
): Promise<{ items: SearchHit[]; nextCursor: SearchCursor | null } | null> {
  const visible = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT w.id
    FROM workspaces w
    WHERE w.id = ${input.workspaceId}::uuid
      AND w.organization_id = ${input.organizationId}::uuid
      AND w.organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
      AND (
        (
          w.owner_user_id = ${input.userId}::uuid
          AND ${input.userId}::uuid = NULLIF(current_setting('app.current_user_id', true), '')::uuid
        )
        OR (
          w.visibility::text = 'TEAM'
          AND EXISTS (
            SELECT 1
            FROM workspace_members m
            WHERE m.workspace_id = w.id
              AND m.organization_id = w.organization_id
              AND m.user_id = ${input.userId}::uuid
              AND m.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
              AND m.status::text = 'ACTIVE'
          )
        )
      )
    LIMIT 1
  `);
  if (visible.length === 0) {
    return null;
  }

  const cursor = input.cursor;
  const rows: Array<{
    document_id: string;
    document_version_id: string;
    title: string;
    snippet: string;
    rank: string;
    created_at: Date;
  }> = await tx.$queryRaw(Prisma.sql`
    SELECT
      hits.document_id,
      hits.document_version_id,
      hits.title,
      hits.snippet,
      hits.rank,
      hits.created_at
    FROM (
      SELECT
        d.id AS document_id,
        dv.id AS document_version_id,
        d.title,
        d.created_at,
        ts_headline(
          'russian',
          de.text_content,
          websearch_to_tsquery('russian', ${input.query}),
          ${HEADLINE_OPTIONS}
        ) AS snippet,
        ts_rank_cd(de.search_tsv, websearch_to_tsquery('russian', ${input.query}))::text AS rank
      FROM document_extractions de
      JOIN document_versions dv ON dv.id = de.document_version_id
      JOIN documents d
        ON d.id = de.document_id
       AND d.organization_id = de.organization_id
      WHERE de.search_tsv @@ websearch_to_tsquery('russian', ${input.query})
        AND dv.search_eligible = true
        AND dv.id = d.current_version_id
        AND d.organization_id = ${input.organizationId}::uuid
        AND d.organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
        AND d.workspace_id = ${input.workspaceId}::uuid
        AND d.status::text NOT IN ('deletion_pending', 'deleted', 'archived')
        AND (
          EXISTS (
            SELECT 1
            FROM workspaces w
            WHERE w.id = d.workspace_id
              AND w.organization_id = d.organization_id
              AND w.owner_user_id = ${input.userId}::uuid
              AND w.owner_user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
          )
          OR EXISTS (
            SELECT 1
            FROM workspaces w
            JOIN workspace_members m
              ON m.workspace_id = w.id
             AND m.organization_id = w.organization_id
            WHERE w.id = d.workspace_id
              AND w.organization_id = d.organization_id
              AND w.visibility::text = 'TEAM'
              AND m.user_id = ${input.userId}::uuid
              AND m.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
              AND m.status::text = 'ACTIVE'
          )
        )
    ) hits
    ${
      cursor
        ? Prisma.sql`WHERE (
            hits.rank::real < ${cursor.rank}::real
            OR (
              hits.rank::real = ${cursor.rank}::real
              AND hits.created_at < ${cursor.createdAt}
            )
            OR (
              hits.rank::real = ${cursor.rank}::real
              AND hits.created_at = ${cursor.createdAt}
              AND hits.document_id < ${cursor.id}::uuid
            )
          )`
        : Prisma.empty
    }
    ORDER BY hits.rank::real DESC, hits.created_at DESC, hits.document_id DESC
    LIMIT ${input.limit + 1}
  `);

  const page = rows.slice(0, input.limit);
  const items = page.map((row) => ({
    documentId: row.document_id,
    documentVersionId: row.document_version_id,
    title: row.title,
    snippet: row.snippet,
    rank: Number(row.rank),
    createdAt: row.created_at,
    rankText: row.rank,
  }));
  const last = items.at(-1);
  const nextCursor: SearchCursor | null =
    rows.length > input.limit && last
      ? { rank: last.rankText, createdAt: last.createdAt, id: last.documentId }
      : null;
  return { items, nextCursor };
}
