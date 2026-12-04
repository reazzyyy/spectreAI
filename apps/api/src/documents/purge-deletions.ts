import { DELETION_PURGE_DELAY_MS } from "@spectre/access";
import type { PrismaClient, PrismaTxClient } from "@spectre/db";

export interface BlobDeleter {
  delete(storageKey: string): Promise<void>;
  /**
   * Optional. A throw aborts the scan before any delete, so a missing or
   * unconfigured root is not treated as confirmation that objects are gone.
   */
  assertAvailable?(): Promise<void>;
}

/** Counts only. Storage keys, file bytes, and storage error text are not included. */
export interface DocumentPurgeReport {
  purged: number;
  storageFailed: number;
  unresolved: number;
  dbFailed: number;
  /** A new storage key appeared after the snapshot. The journal stays open. */
  incomplete: number;
  /** Journal is open, but the document is not deletion_pending. Nothing was deleted. */
  inconsistent: number;
  overdue: number;
}

export interface PurgeDueOptions {
  /**
   * Test seam. Invoked inside the commit transaction after the document rows
   * are deleted and before `purgedAt` is set. A throw rolls that transaction back.
   */
  beforeCommit?: () => Promise<void>;
  /**
   * Test seam. Runs after the locked key snapshot and before any storage delete,
   * on the same transaction. Used to prove a new key aborts the purge.
   */
  beforeStorageDelete?: (tx: PrismaTxClient) => Promise<void>;
}

/**
 * A resolved `delete` means the object is gone. `ENOENT` / `NOT_FOUND` /
 * `NoSuchKey` are the same outcome. Any other throw is not success.
 * The message is ignored so a path or key inside it cannot be treated as a signal.
 */
export function isConfirmedStorageAbsence(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === "ENOENT" || code === "NOT_FOUND" || code === "NoSuchKey";
}

/**
 * Moves unfinished journals to eligible-at-requestedAt (D-047 variant B).
 * Does not change `requestedAt` or rows that already have `purgedAt`.
 * Running it twice updates nothing the second time.
 */
export async function alignPendingDeletionEligibility(
  db: PrismaClient,
  organizationId?: string,
): Promise<number> {
  if (organizationId) {
    return db.$executeRaw`
      UPDATE deletion_journal
      SET purge_after = requested_at
      WHERE purged_at IS NULL
        AND purge_after <> requested_at
        AND object_type = 'document'
        AND organization_id = ${organizationId}::uuid
    `;
  }
  return db.$executeRaw`
    UPDATE deletion_journal
    SET purge_after = requested_at
    WHERE purged_at IS NULL
      AND purge_after <> requested_at
      AND object_type = 'document'
  `;
}

function uniqueKeys(documentKey: string, versions: Array<{ storageKey: string }>): Set<string> {
  const keys = new Set<string>();
  if (documentKey.length > 0) {
    keys.add(documentKey);
  }
  for (const version of versions) {
    if (version.storageKey.length > 0) {
      keys.add(version.storageKey);
    }
  }
  return keys;
}

/**
 * Physically deletes documents whose journal is already eligible (D-019 / D-038 / D-047).
 * A journal row is not enough: the document must still be `deletion_pending`.
 * Uses the migrator connection. One document's failure does not stop the rest.
 * The document row is locked from the key snapshot through the row delete, so a
 * normal version insert waits. A future route that stores a new key must take
 * that same row lock in its own transaction; this purge does not invent a
 * separate version ledger. `purgedAt` is set in the same transaction that
 * removes the document rows, and only after every storage key has been
 * confirmed gone. Does not delete audit rows and does not change a live status
 * to deletion_pending.
 */
export async function purgeDueDocumentDeletions(
  db: PrismaClient,
  storage: BlobDeleter,
  now: Date,
  organizationId?: string,
  options?: PurgeDueOptions,
): Promise<DocumentPurgeReport> {
  const orgFilter = organizationId ? { organizationId } : {};
  const due = await db.deletionJournal.findMany({
    where: {
      objectType: "document",
      purgedAt: null,
      purgeAfter: { lte: now },
      ...orgFilter,
    },
    select: { id: true, organizationId: true, objectId: true },
  });
  const report: DocumentPurgeReport = {
    purged: 0,
    storageFailed: 0,
    unresolved: 0,
    dbFailed: 0,
    incomplete: 0,
    inconsistent: 0,
    overdue: 0,
  };
  if (storage.assertAvailable) {
    try {
      await storage.assertAvailable();
    } catch (error) {
      console.error(error instanceof Error ? error.name : "STORAGE_ROOT_UNAVAILABLE");
      report.storageFailed = due.length;
      report.overdue = await countOverdue(db, now, orgFilter);
      return report;
    }
  }

  for (const entry of due) {
    try {
      const outcome = await purgeOne(db, storage, now, entry, options);
      if (outcome !== "already") {
        report[outcome] += 1;
      }
    } catch {
      report.dbFailed += 1;
    }
  }

  report.overdue = await countOverdue(db, now, orgFilter);
  return report;
}

function countOverdue(
  db: PrismaClient,
  now: Date,
  orgFilter: { organizationId?: string },
): Promise<number> {
  return db.deletionJournal.count({
    where: {
      objectType: "document",
      purgedAt: null,
      requestedAt: { lte: new Date(now.getTime() - DELETION_PURGE_DELAY_MS) },
      ...orgFilter,
    },
  });
}

type PurgeOutcome =
  | "purged"
  | "storageFailed"
  | "unresolved"
  | "dbFailed"
  | "incomplete"
  | "inconsistent"
  | "already";

async function purgeOne(
  db: PrismaClient,
  storage: BlobDeleter,
  now: Date,
  entry: { id: string; organizationId: string; objectId: string },
  options: PurgeDueOptions | undefined,
): Promise<Exclude<PurgeOutcome, "dbFailed"> | "dbFailed"> {
  const document = await db.document.findUnique({
    where: { id: entry.objectId },
    select: { id: true, organizationId: true, status: true },
  });
  if (!document || document.organizationId !== entry.organizationId) {
    return "unresolved";
  }
  if (document.status !== "deletion_pending") {
    return "inconsistent";
  }

  try {
    return await db.$transaction(async (tx: PrismaTxClient) => {
      const locked = await tx.$queryRaw<Array<{ purgedAt: Date | null }>>`
        SELECT purged_at AS "purgedAt"
        FROM deletion_journal
        WHERE id = ${entry.id}::uuid
        FOR UPDATE
      `;
      if (!locked[0]) {
        return "unresolved";
      }
      if (locked[0].purgedAt) {
        return "already";
      }

      const fresh = await tx.$queryRaw<
        Array<{ organizationId: string; status: string; storageKey: string }>
      >`
        SELECT organization_id AS "organizationId", status::text AS status, storage_key AS "storageKey"
        FROM documents
        WHERE id = ${document.id}::uuid
        FOR UPDATE
      `;
      const row = fresh[0];
      if (!row || row.organizationId !== entry.organizationId) {
        return "unresolved";
      }
      if (row.status !== "deletion_pending") {
        return "inconsistent";
      }

      const versions = await tx.documentVersion.findMany({
        where: { documentId: document.id, organizationId: row.organizationId },
        select: { storageKey: true },
      });
      const keys = uniqueKeys(row.storageKey, versions);
      if (options?.beforeStorageDelete) {
        await options.beforeStorageDelete(tx);
      }
      const freshVersions = await tx.documentVersion.findMany({
        where: { documentId: document.id, organizationId: row.organizationId },
        select: { storageKey: true },
      });
      const freshDocument = await tx.document.findUnique({
        where: { id: document.id },
        select: { storageKey: true, status: true },
      });
      if (!freshDocument || freshDocument.status !== "deletion_pending") {
        return "inconsistent";
      }
      const freshKeys = uniqueKeys(freshDocument.storageKey, freshVersions);
      for (const key of freshKeys) {
        if (!keys.has(key)) {
          return "incomplete";
        }
      }

      for (const key of freshKeys) {
        try {
          await storage.delete(key);
        } catch (error) {
          if (!isConfirmedStorageAbsence(error)) {
            return "storageFailed";
          }
        }
      }

      await tx.document.update({
        where: { id: document.id },
        data: { currentVersionId: null },
      });
      await tx.documentExtraction.deleteMany({ where: { documentId: document.id } });
      await tx.documentVersion.deleteMany({ where: { documentId: document.id } });
      await tx.document.delete({ where: { id: document.id } });
      if (options?.beforeCommit) {
        await options.beforeCommit();
      }
      await tx.deletionJournal.update({
        where: { id: entry.id },
        data: { purgedAt: now },
      });
      return "purged";
    });
  } catch {
    return "dbFailed";
  }
}
