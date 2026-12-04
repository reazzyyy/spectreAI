/**
 * Ops entry for document purge (D-038 / D-047). Does not log storage keys.
 * Prints counts, including overdue journals. Exit 0 after a finished scan:
 * a per-document failure stays in the journal for the next run.
 */
import { createPrismaClient } from "@spectre/db";
import { createLocalObjectStorageFromEnv } from "../documents/local-object-storage.js";
import { purgeDueDocumentDeletions } from "../documents/purge-deletions.js";

async function main(): Promise<void> {
  const prisma = createPrismaClient({ purpose: "migrator" });
  const storage = createLocalObjectStorageFromEnv();
  const report = await purgeDueDocumentDeletions(prisma, storage, new Date());
  console.log(
    `document_purge purged=${report.purged} storage_failed=${report.storageFailed} unresolved=${report.unresolved} db_failed=${report.dbFailed} incomplete=${report.incomplete} inconsistent=${report.inconsistent} overdue=${report.overdue}`,
  );
  await prisma.$disconnect();
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.name : "PURGE_FAILED");
  process.exit(1);
});
