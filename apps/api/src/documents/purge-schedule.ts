import { createPrismaClient, type PrismaClient } from "@spectre/db";
import { createLocalObjectStorageFromEnv } from "./local-object-storage.js";
import {
  purgeDueDocumentDeletions,
  type DocumentPurgeReport,
} from "./purge-deletions.js";

/** How often a running worker retries open purges. Not a tight loop. */
export const DOCUMENT_PURGE_INTERVAL_MS = 15 * 60 * 1000;

export interface DocumentPurgeSchedule {
  stop(): Promise<void>;
}

/**
 * Runs the document purge once immediately, then on a fixed interval.
 * A tick that is still running is skipped, so one process does not overlap itself.
 * Two processes stay correct via the journal row lock inside the purge.
 * Logs counts only. Does not start a separate service.
 *
 * The 24h deadline is met only while this loop or `purge:deletions` actually runs.
 */
export function startDocumentPurgeSchedule(options?: {
  intervalMs?: number;
  run?: () => Promise<DocumentPurgeReport>;
  db?: PrismaClient;
}): DocumentPurgeSchedule {
  const db = options?.db ?? createPrismaClient({ purpose: "migrator" });
  const ownsDb = !options?.db && !options?.run;
  const storage = createLocalObjectStorageFromEnv();
  let stopped = false;
  let running = false;

  const tick = async (): Promise<void> => {
    if (stopped || running) {
      return;
    }
    running = true;
    try {
      const report = options?.run
        ? await options.run()
        : await purgeDueDocumentDeletions(db, storage, new Date());
      console.info(
        `document_purge purged=${report.purged} storage_failed=${report.storageFailed} unresolved=${report.unresolved} db_failed=${report.dbFailed} incomplete=${report.incomplete} inconsistent=${report.inconsistent} overdue=${report.overdue}`,
      );
    } catch (error) {
      console.error(error instanceof Error ? error.name : "PURGE_FAILED");
    } finally {
      running = false;
    }
  };

  void tick();
  const timer = setInterval(() => {
    void tick();
  }, options?.intervalMs ?? DOCUMENT_PURGE_INTERVAL_MS);
  timer.unref?.();

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      while (running) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      if (ownsDb) {
        await db.$disconnect();
      }
    },
  };
}
