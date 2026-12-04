import { DELETION_PURGE_DELAY_MS } from "@spectre/access";
import type { PrismaClient, PrismaTxClient } from "@spectre/db";

export interface BlobDeleter {
  delete(storageKey: string): Promise<void>;
}

/** Counts only. Storage keys, file bytes, and storage error text are not included. */
export interface DocumentPurgeReport {
  purged: number;
  storageFailed: number;
  unresolved: number;
  dbFailed: number;
  /** A new storage key appeared after the blobs were deleted. The journal stays open. */
  incomplete: number;
  overdue: number;
}

export interface PurgeDueOptions {
  /**
   * Test seam. Invoked inside the commit transaction after the document rows
   * are deleted and before `purgedAt` is set. A throw rolls that transaction back.
   */
  beforeCommit?: () => Promise<void>;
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
        AND organization_id = ${organizationId}::uuid
    `;
  }
  return db.$executeRaw`
    UPDATE deletion_journal
    SET purge_after = requested_at
    WHERE purged_at IS NULL
      AND purge_after <> requested_at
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
 * Uses the migrator connection. One document's failure does not stop the rest.
 * `purgedAt` is set in the same transaction that removes the document rows, and
 * only after every storage key has been confirmed gone. Does not delete audit rows.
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
    overdue: 0,
  };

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

  report.overdue = await db.deletionJournal.count({
    where: {
      objectType: "document",
      purgedAt: null,
      requestedAt: { lte: new Date(now.getTime() - DELETION_PURGE_DELAY_MS) },
      ...orgFilter,
    },
  });
  return report;
}

type PurgeOutcome =
  | "purged"
  | "storageFailed"
  | "unresolved"
  | "dbFailed"
  | "incomplete"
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
    select: { id: true, organizationId: true, storageKey: true },
  });
  if (!document || document.organizationId !== entry.organizationId) {
    return "unresolved";
  }

  const versions = await db.documentVersion.findMany({
    where: { documentId: document.id, organizationId: document.organizationId },
    select: { storageKey: true },
  });
  const keys = uniqueKeys(document.storageKey, versions);
  for (const key of keys) {
    try {
      await storage.delete(key);
    } catch (error) {
      if (!isConfirmedStorageAbsence(error)) {
        return "storageFailed";
      }
    }
  }

  try {
    const committed = await db.$transaction(async (tx: PrismaTxClient) => {
      const locked = await tx.$queryRaw<Array<{ purgedAt: Date | null }>>`
        SELECT purged_at AS "purgedAt"
        FROM deletion_journal
        WHERE id = ${entry.id}::uuid
        FOR UPDATE
      `;
      if (!locked[0]) {
        return "unresolved" as const;
      }
      if (locked[0].purgedAt) {
        return "already" as const;
      }

      const fresh = await tx.document.findUnique({
        where: { id: document.id },
        select: { id: true, organizationId: true, storageKey: true },
      });
      if (!fresh || fresh.organizationId !== entry.organizationId) {
        return "unresolved" as const;
      }

      const freshVersions = await tx.documentVersion.findMany({
        where: { documentId: fresh.id, organizationId: fresh.organizationId },
        select: { storageKey: true },
      });
      const freshKeys = uniqueKeys(fresh.storageKey, freshVersions);
      for (const key of freshKeys) {
        if (!keys.has(key)) {
          return "incomplete" as const;
        }
      }

      await tx.document.update({
        where: { id: fresh.id },
        data: { currentVersionId: null },
      });
      await tx.documentExtraction.deleteMany({ where: { documentId: fresh.id } });
      await tx.documentVersion.deleteMany({ where: { documentId: fresh.id } });
      await tx.document.delete({ where: { id: fresh.id } });
      if (options?.beforeCommit) {
        await options.beforeCommit();
      }
      await tx.deletionJournal.update({
        where: { id: entry.id },
        data: { purgedAt: now },
      });
      return "purged" as const;
    });

    return committed;
  } catch {
    return "dbFailed";
  }
}
