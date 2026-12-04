import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DocumentAccess } from "@spectre/access";
import { createPrismaClient, withActorContext, type PrismaClient, type PrismaTxClient } from "@spectre/db";
import { afterAll, describe, expect, it, vi } from "vitest";
import { EXTRACT_JOB_TYPE } from "../src/documents/extract-limits.js";
import { LocalObjectStorage } from "../src/documents/local-object-storage.js";
import { createPrismaDocumentStore } from "../src/documents/prisma-document-store.js";
import {
  alignPendingDeletionEligibility,
  purgeDueDocumentDeletions,
  type BlobDeleter,
} from "../src/documents/purge-deletions.js";
import {
  SEARCH_PUBLISH_JOB_TYPE,
  searchPublishIdempotencyKey,
} from "../src/documents/search-publish.js";
import { searchWorkspaceDocuments } from "../src/documents/search-query.js";
import { ExtractJobProcessor } from "../src/worker/extract-job.processor.js";
import { SearchPublishJobProcessor } from "../src/worker/search-publish-job.processor.js";

/**
 * PostgreSQL integration for physical purge (D-047).
 * Storage is in-memory. No real files and no storage keys in assertions' logs.
 */
describe("document purge reliability", () => {
  const migrator = createPrismaClient({ purpose: "migrator" });
  const runtime = createPrismaClient({ purpose: "runtime" });

  afterAll(async () => {
    await Promise.all([migrator.$disconnect(), runtime.$disconnect()]);
  });

  it("purges every version once, keeps the audit row, and ignores a second run", async () => {
    const fx = await seed(migrator);
    try {
      const shared = `blob-${randomUUID()}`;
      const extra = `blob-${randomUUID()}`;
      const doc = await addDocument(migrator, fx, [shared, shared, extra]);
      const storage = new MemoryStorage([shared, extra]);
      const requestedAt = new Date("2026-12-01T00:00:00.000Z");
      await confirmPending(migrator, fx, doc.documentId, requestedAt);
      await migrator.auditEvent.create({
        data: {
          organizationId: fx.orgId,
          actorUserId: fx.userId,
          action: "document.delete",
          objectType: "document",
          objectId: doc.documentId,
        },
      });

      const first = await purgeDueDocumentDeletions(migrator, storage, new Date(), fx.orgId);
      expect(first.purged).toBe(1);
      expect(storage.calls).toEqual([shared, extra]);
      expect(await migrator.document.findUnique({ where: { id: doc.documentId } })).toBeNull();
      expect(await migrator.documentVersion.count({ where: { documentId: doc.documentId } })).toBe(0);
      expect(await migrator.documentExtraction.count({ where: { documentId: doc.documentId } })).toBe(0);
      const row = await migrator.deletionJournal.findFirst({
        where: { organizationId: fx.orgId, objectId: doc.documentId },
      });
      expect(row?.purgedAt).not.toBeNull();
      expect(
        await migrator.auditEvent.count({
          where: { organizationId: fx.orgId, objectId: doc.documentId },
        }),
      ).toBe(1);

      const again = await purgeDueDocumentDeletions(
        migrator,
        storage,
        new Date(Date.now() + 1000),
        fx.orgId,
      );
      expect(again.purged).toBe(0);
      expect(storage.calls).toEqual([shared, extra]);
    } finally {
      await fx.cleanup();
    }
  });

  it("does not mark success when storage is down, partially deleted, unknown, or already absent", async () => {
    const fx = await seed(migrator);
    try {
      const downKey = `down-${randomUUID()}`;
      const partialA = `part-a-${randomUUID()}`;
      const partialB = `part-b-${randomUUID()}`;
      const unknownKey = `unknown-${randomUUID()}`;
      const absentKey = `absent-${randomUUID()}`;
      const down = await addDocument(migrator, fx, [downKey]);
      const partial = await addDocument(migrator, fx, [partialA, partialB]);
      const unknown = await addDocument(migrator, fx, [unknownKey]);
      const absent = await addDocument(migrator, fx, [absentKey]);
      const now = new Date();
      for (const id of [down.documentId, partial.documentId, unknown.documentId, absent.documentId]) {
        await confirmPending(migrator, fx, id, now);
      }
      const storage = new MemoryStorage([downKey, partialA, partialB, unknownKey]);
      storage.failCodes.set(downKey, "EACCES");
      storage.failCodes.set(partialB, "EACCES");
      storage.plainFailure = unknownKey;

      const errors: string[] = [];
      const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        errors.push(args.map((item) => String(item)).join(" "));
      });
      const report = await purgeDueDocumentDeletions(migrator, storage, now, fx.orgId);
      spy.mockRestore();

      expect(report.storageFailed).toBe(3);
      expect(report.purged).toBe(1);
      expect(await migrator.document.findUnique({ where: { id: down.documentId } })).not.toBeNull();
      expect(await migrator.document.findUnique({ where: { id: partial.documentId } })).not.toBeNull();
      expect(await migrator.document.findUnique({ where: { id: unknown.documentId } })).not.toBeNull();
      expect(await migrator.document.findUnique({ where: { id: absent.documentId } })).toBeNull();
      for (const id of [down.documentId, partial.documentId, unknown.documentId]) {
        const row = await migrator.deletionJournal.findFirst({
          where: { organizationId: fx.orgId, objectId: id },
        });
        expect(row?.purgedAt).toBeNull();
      }
      expect(errors.join(" ")).not.toContain(unknownKey);

      storage.failCodes.delete(partialB);
      const retried = await purgeDueDocumentDeletions(migrator, storage, now, fx.orgId);
      expect(retried.purged).toBe(1);
      expect(await migrator.document.findUnique({ where: { id: partial.documentId } })).toBeNull();
      expect(storage.objects.has(partialA)).toBe(false);
      expect(storage.objects.has(partialB)).toBe(false);
    } finally {
      await fx.cleanup();
    }
  });

  it("keeps the journal open for a missing document or a different organization", async () => {
    const owner = await seed(migrator);
    const other = await seed(migrator);
    try {
      const key = `foreign-${randomUUID()}`;
      const foreign = await addDocument(migrator, other, [key]);
      const storage = new MemoryStorage([key]);
      const now = new Date();
      await migrator.deletionJournal.create({
        data: {
          organizationId: owner.orgId,
          objectType: "document",
          objectId: foreign.documentId,
          requestedByUserId: owner.userId,
          confirmerUserId: owner.confirmerId,
          requestedAt: now,
          purgeAfter: now,
        },
      });
      await journal(migrator, owner, randomUUID(), now, now);

      const report = await purgeDueDocumentDeletions(migrator, storage, now, owner.orgId);
      expect(report.unresolved).toBe(2);
      expect(report.purged).toBe(0);
      expect(storage.calls).toEqual([]);
      expect(await migrator.document.findUnique({ where: { id: foreign.documentId } })).not.toBeNull();
      const rows = await migrator.deletionJournal.findMany({ where: { organizationId: owner.orgId } });
      expect(rows).toHaveLength(2);
      expect(rows[0]?.purgedAt).toBeNull();
      expect(rows[1]?.purgedAt).toBeNull();
    } finally {
      await other.cleanup();
      await owner.cleanup();
    }
  });

  it("rolls the database back when the commit fails and completes on the next run", async () => {
    const fx = await seed(migrator);
    try {
      const key = `tx-${randomUUID()}`;
      const doc = await addDocument(migrator, fx, [key]);
      const storage = new MemoryStorage([key]);
      const now = new Date();
      await confirmPending(migrator, fx, doc.documentId, now);
      const failed = await purgeDueDocumentDeletions(migrator, storage, now, fx.orgId, {
        beforeCommit: async () => {
          throw new Error("db down");
        },
      });
      expect(failed.dbFailed).toBe(1);
      expect(failed.purged).toBe(0);
      expect(storage.objects.has(key)).toBe(false);
      expect(await migrator.document.findUnique({ where: { id: doc.documentId } })).not.toBeNull();
      const open = await migrator.deletionJournal.findFirst({
        where: { organizationId: fx.orgId, objectId: doc.documentId },
      });
      expect(open?.purgedAt).toBeNull();

      const again = await purgeDueDocumentDeletions(migrator, storage, now, fx.orgId);
      expect(again.purged).toBe(1);
      expect(await migrator.document.findUnique({ where: { id: doc.documentId } })).toBeNull();
    } finally {
      await fx.cleanup();
    }
  });

  it("lets two purge processes finish one journal", async () => {
    const fx = await seed(migrator);
    try {
      const key = `race-${randomUUID()}`;
      const doc = await addDocument(migrator, fx, [key]);
      const storage = new MemoryStorage([key]);
      storage.delayMs = 40;
      const now = new Date();
      await confirmPending(migrator, fx, doc.documentId, now);
      const [left, right] = await Promise.all([
        purgeDueDocumentDeletions(migrator, storage, now, fx.orgId),
        purgeDueDocumentDeletions(migrator, storage, now, fx.orgId),
      ]);
      expect(left.purged + right.purged).toBe(1);
      expect(await migrator.document.findUnique({ where: { id: doc.documentId } })).toBeNull();
      const row = await migrator.deletionJournal.findFirst({
        where: { organizationId: fx.orgId, objectId: doc.documentId },
      });
      expect(row?.purgedAt).not.toBeNull();
    } finally {
      await fx.cleanup();
    }
  });

  it("still retries a deletion after the 24h deadline", async () => {
    const fx = await seed(migrator);
    try {
      const key = `late-${randomUUID()}`;
      const doc = await addDocument(migrator, fx, [key]);
      const requestedAt = new Date(Date.now() - 48 * 60 * 60 * 1000);
      await confirmPending(migrator, fx, doc.documentId, requestedAt);
      const storage = new MemoryStorage([key]);
      storage.failCodes.set(key, "EACCES");
      const blocked = await purgeDueDocumentDeletions(migrator, storage, new Date(), fx.orgId);
      expect(blocked.overdue).toBeGreaterThanOrEqual(1);
      expect(blocked.storageFailed).toBe(1);
      expect(await migrator.document.findUnique({ where: { id: doc.documentId } })).not.toBeNull();

      storage.failCodes.delete(key);
      const done = await purgeDueDocumentDeletions(migrator, storage, new Date(), fx.orgId);
      expect(done.purged).toBe(1);
      expect(done.overdue).toBe(0);
    } finally {
      await fx.cleanup();
    }
  });

  it("purges a newly confirmed deletion at once and only rewrites unfinished journals", async () => {
    const fx = await seed(migrator);
    try {
      const key = `new-${randomUUID()}`;
      const doc = await addDocument(migrator, fx, [key]);
      const requestedAt = new Date("2026-12-04T08:00:00.000Z");
      await withActorContext(runtime, { userId: fx.userId, organizationId: fx.orgId }, async (tx) => {
        const access = new DocumentAccess(createPrismaDocumentStore(tx));
        expect(
          await access.requestDeletion(fx.orgId, doc.documentId, fx.userId, fx.confirmerId, requestedAt),
        ).toEqual({ outcome: "pending" });
        expect(await access.readForOrganization(fx.orgId, doc.documentId)).toBeNull();
      });
      const created = await migrator.deletionJournal.findFirstOrThrow({
        where: { organizationId: fx.orgId, objectId: doc.documentId },
      });
      expect(created.purgeAfter.toISOString()).toBe(requestedAt.toISOString());
      expect(created.requestedAt.toISOString()).toBe(requestedAt.toISOString());

      const legacyId = randomUUID();
      const doneId = randomUUID();
      const legacyRequested = new Date("2026-11-01T00:00:00.000Z");
      const legacyPurge = new Date(legacyRequested.getTime() + 24 * 60 * 60 * 1000);
      await migrator.deletionJournal.create({
        data: {
          organizationId: fx.orgId,
          objectType: "document",
          objectId: legacyId,
          requestedByUserId: fx.userId,
          confirmerUserId: fx.confirmerId,
          requestedAt: legacyRequested,
          purgeAfter: legacyPurge,
        },
      });
      const otherId = randomUUID();
      await migrator.deletionJournal.create({
        data: {
          organizationId: fx.orgId,
          objectType: "workspace",
          objectId: otherId,
          requestedByUserId: fx.userId,
          confirmerUserId: fx.confirmerId,
          requestedAt: legacyRequested,
          purgeAfter: legacyPurge,
        },
      });
      await migrator.deletionJournal.create({
        data: {
          organizationId: fx.orgId,
          objectType: "document",
          objectId: doneId,
          requestedByUserId: fx.userId,
          confirmerUserId: fx.confirmerId,
          requestedAt: legacyRequested,
          purgeAfter: legacyPurge,
          purgedAt: new Date("2026-11-02T00:00:00.000Z"),
        },
      });

      expect(await alignPendingDeletionEligibility(migrator, fx.orgId)).toBe(1);
      expect(await alignPendingDeletionEligibility(migrator, fx.orgId)).toBe(0);
      const legacy = await migrator.deletionJournal.findFirstOrThrow({
        where: { organizationId: fx.orgId, objectId: legacyId },
      });
      const done = await migrator.deletionJournal.findFirstOrThrow({
        where: { organizationId: fx.orgId, objectId: doneId },
      });
      expect(legacy.requestedAt.toISOString()).toBe(legacyRequested.toISOString());
      expect(legacy.purgeAfter.toISOString()).toBe(legacyRequested.toISOString());
      expect(legacy.purgedAt).toBeNull();
      expect(done.purgeAfter.toISOString()).toBe(legacyPurge.toISOString());
      expect(done.purgedAt).not.toBeNull();
      const other = await migrator.deletionJournal.findFirstOrThrow({
        where: { organizationId: fx.orgId, objectType: "workspace", objectId: otherId },
      });
      expect(other.purgeAfter.toISOString()).toBe(legacyPurge.toISOString());
      expect(other.requestedAt.toISOString()).toBe(legacyRequested.toISOString());

      const storage = new MemoryStorage([key]);
      const report = await purgeDueDocumentDeletions(
        migrator,
        storage,
        new Date(requestedAt.getTime() + 1000),
        fx.orgId,
      );
      expect(report.purged).toBe(1);
      expect(await migrator.document.findUnique({ where: { id: doc.documentId } })).toBeNull();
    } finally {
      await fx.cleanup();
    }
  });

  it("does not purge another organization's due document", async () => {
    const left = await seed(migrator);
    const right = await seed(migrator);
    try {
      const leftKey = `org-a-${randomUUID()}`;
      const rightKey = `org-b-${randomUUID()}`;
      const leftDoc = await addDocument(migrator, left, [leftKey]);
      const rightDoc = await addDocument(migrator, right, [rightKey]);
      const now = new Date();
      await confirmPending(migrator, left, leftDoc.documentId, now);
      await confirmPending(migrator, right, rightDoc.documentId, now);
      const storage = new MemoryStorage([leftKey, rightKey]);
      const report = await purgeDueDocumentDeletions(migrator, storage, now, left.orgId);
      expect(report.purged).toBe(1);
      expect(await migrator.document.findUnique({ where: { id: leftDoc.documentId } })).toBeNull();
      expect(await migrator.document.findUnique({ where: { id: rightDoc.documentId } })).not.toBeNull();
      expect(storage.objects.has(rightKey)).toBe(true);
    } finally {
      await right.cleanup();
      await left.cleanup();
    }
  });

  it("hides a pending document from read and search while extract and publish cannot revive it", async () => {
    const fx = await seed(migrator);
    try {
      const hiddenKey = `hide-${randomUUID()}`;
      const visibleKey = `show-${randomUUID()}`;
      const hidden = await addDocument(migrator, fx, [hiddenKey]);
      const visible = await addDocument(migrator, fx, [visibleKey]);
      const text = "договор поставки";
      for (const doc of [hidden, visible]) {
        await migrator.documentExtraction.create({
          data: {
            organizationId: fx.orgId,
            documentId: doc.documentId,
            documentVersionId: doc.versionIds[0]!,
            charCount: text.length,
            extractor: "test",
            textContent: text,
          },
        });
        await migrator.documentVersion.update({
          where: { id: doc.versionIds[0]! },
          data: { searchEligible: true },
        });
      }
      await migrator.document.update({
        where: { id: hidden.documentId },
        data: { status: "deletion_pending" },
      });
      const now = new Date();
      await journal(migrator, fx, hidden.documentId, now, new Date(now.getTime() + 60_000));

      await withActorContext(runtime, { userId: fx.userId, organizationId: fx.orgId }, async (tx) => {
        const access = new DocumentAccess(createPrismaDocumentStore(tx));
        expect(await access.readForOrganization(fx.orgId, hidden.documentId)).toBeNull();
        const page = await searchWorkspaceDocuments(tx, {
          organizationId: fx.orgId,
          userId: fx.userId,
          workspaceId: fx.workspaceId,
          query: "договор",
          limit: 10,
        });
        expect(page?.items.map((item) => item.documentId)).toEqual([visible.documentId]);
      });

      const extractJobId = randomUUID();
      await migrator.aiJob.create({
        data: {
          id: extractJobId,
          organizationId: fx.orgId,
          documentId: hidden.documentId,
          createdByUserId: fx.userId,
          type: EXTRACT_JOB_TYPE,
          status: "queued",
          idempotencyKey: `extract-${extractJobId}`,
        },
      });
      let extracted = false;
      const processor = new ExtractJobProcessor({
        extractText: async () => {
          extracted = true;
          return { ok: true, text: "revived", pageCount: null, extractor: "test" };
        },
      });
      await processor.process(extractJobId);
      expect(extracted).toBe(false);
      expect(
        (await migrator.document.findUnique({ where: { id: hidden.documentId } }))?.status,
      ).toBe("deletion_pending");
      expect(
        (await migrator.documentExtraction.findUnique({ where: { documentId: hidden.documentId } }))
          ?.textContent,
      ).toBe(text);
      await migrator.documentVersion.update({
        where: { id: hidden.versionIds[0]! },
        data: { searchEligible: false },
      });
      expect(
        (await migrator.aiJob.findUnique({ where: { id: extractJobId } }))?.lastErrorCode,
      ).toBe("DOCUMENT_DELETION_PENDING");

      const publishJobId = randomUUID();
      await migrator.aiJob.create({
        data: {
          id: publishJobId,
          organizationId: fx.orgId,
          documentId: hidden.documentId,
          createdByUserId: fx.userId,
          type: SEARCH_PUBLISH_JOB_TYPE,
          status: "queued",
          idempotencyKey: searchPublishIdempotencyKey(hidden.versionIds[0]!),
        },
      });
      await new SearchPublishJobProcessor().process(publishJobId);
      expect(
        (await migrator.documentVersion.findUnique({ where: { id: hidden.versionIds[0]! } }))
          ?.searchEligible,
      ).toBe(false);
      expect(
        (await migrator.aiJob.findUnique({ where: { id: publishJobId } }))?.lastErrorCode,
      ).toBe("DOCUMENT_NOT_PUBLISHABLE");
      expect(
        (await migrator.document.findUnique({ where: { id: hidden.documentId } }))?.status,
      ).toBe("deletion_pending");
    } finally {
      await fx.cleanup();
    }
  });

  it("does not drop a storage key that appears while the first objects are being deleted", async () => {
    const fx = await seed(migrator);
    try {
      const first = `first-${randomUUID()}`;
      const extra = `extra-${randomUUID()}`;
      const doc = await addDocument(migrator, fx, [first]);
      const storage = new MemoryStorage([first, extra]);
      const now = new Date();
      await confirmPending(migrator, fx, doc.documentId, now);
      const blocked = await purgeDueDocumentDeletions(migrator, storage, now, fx.orgId, {
        beforeStorageDelete: async (tx) => {
          await tx.documentVersion.create({
            data: {
              organizationId: fx.orgId,
              documentId: doc.documentId,
              versionNumber: 2,
              originalFileName: "next.txt",
              mimeType: "text/plain",
              byteSize: 1,
              checksumSha256: "def",
              storageKey: extra,
              uploadedByUserId: fx.userId,
            },
          });
        },
      });
      expect(blocked.incomplete).toBe(1);
      expect(blocked.purged).toBe(0);
      expect(storage.calls).toEqual([]);
      expect(await migrator.document.findUnique({ where: { id: doc.documentId } })).not.toBeNull();
      const open = await migrator.deletionJournal.findFirst({
        where: { organizationId: fx.orgId, objectId: doc.documentId },
      });
      expect(open?.purgedAt).toBeNull();

      const done = await purgeDueDocumentDeletions(migrator, storage, now, fx.orgId);
      expect(done.purged).toBe(1);
      expect(storage.objects.has(extra)).toBe(false);
      expect(await migrator.document.findUnique({ where: { id: doc.documentId } })).toBeNull();
    } finally {
      await fx.cleanup();
    }
  });

  it("does not delete storage when the journal does not match deletion_pending", async () => {
    const fx = await seed(migrator);
    try {
      const now = new Date();
      const storage = new MemoryStorage([]);
      const cases = ["ready", "processing", "archived"] as const;
      const ids: string[] = [];
      for (const status of cases) {
        const doc = await addDocument(migrator, fx, [`key-${status}-${randomUUID()}`]);
        await migrator.document.update({ where: { id: doc.documentId }, data: { status } });
        await journal(migrator, fx, doc.documentId, now, now);
        ids.push(doc.documentId);
      }
      const pending = await addDocument(migrator, fx, [`key-pending-${randomUUID()}`]);
      await confirmPending(migrator, fx, pending.documentId, now);
      storage.objects.add(`key-pending-${pending.documentId}`);
      const pendingRow = await migrator.document.findUniqueOrThrow({ where: { id: pending.documentId } });
      storage.objects.add(pendingRow.storageKey);

      const report = await purgeDueDocumentDeletions(migrator, storage, now, fx.orgId);
      expect(report.inconsistent).toBe(3);
      expect(report.purged).toBe(1);
      expect(storage.calls).toEqual([pendingRow.storageKey]);
      for (const id of ids) {
        expect(await migrator.document.findUnique({ where: { id } })).not.toBeNull();
        const row = await migrator.deletionJournal.findFirst({
          where: { organizationId: fx.orgId, objectId: id },
        });
        expect(row?.purgedAt).toBeNull();
      }

      const flipped = await addDocument(migrator, fx, [`flip-${randomUUID()}`]);
      await confirmPending(migrator, fx, flipped.documentId, now);
      const flippedStorage = new MemoryStorage([`unused-${randomUUID()}`]);
      const blocked = await purgeDueDocumentDeletions(migrator, flippedStorage, now, fx.orgId, {
        beforeStorageDelete: async (tx) => {
          await tx.document.update({
            where: { id: flipped.documentId },
            data: { status: "ready" },
          });
        },
      });
      expect(blocked.inconsistent).toBe(4);
      expect(blocked.purged).toBe(0);
      expect(flippedStorage.calls).toEqual([]);
      expect(
        (await migrator.document.findUnique({ where: { id: flipped.documentId } }))?.status,
      ).toBe("ready");

      await migrator.document.update({
        where: { id: ids[0] },
        data: { status: "deletion_pending" },
      });
      const store = createPrismaDocumentStore(migrator);
      expect(await store.updateStatus(ids[0]!, "ready")).toBeNull();
      expect((await migrator.document.findUnique({ where: { id: ids[0] } }))?.status).toBe(
        "deletion_pending",
      );
    } finally {
      await fx.cleanup();
    }
  });

  it("does not treat a missing storage root as a deleted object", async () => {
    const fx = await seed(migrator);
    const previousEnv = process.env.APP_ENV;
    const previousRoot = process.env.DOCUMENT_STORAGE_ROOT;
    try {
      const key = `root-${randomUUID()}`;
      const doc = await addDocument(migrator, fx, [key]);
      const now = new Date();
      await confirmPending(migrator, fx, doc.documentId, now);
      process.env.APP_ENV = "production";
      delete process.env.DOCUMENT_STORAGE_ROOT;
      const storage = new LocalObjectStorage(path.join(tmpdir(), `missing-root-${randomUUID()}`));
      const errors: string[] = [];
      const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        errors.push(args.map((item) => String(item)).join(" "));
      });
      const report = await purgeDueDocumentDeletions(migrator, storage, now, fx.orgId);
      spy.mockRestore();
      expect(report.purged).toBe(0);
      expect(report.storageFailed).toBe(1);
      expect(await migrator.document.findUnique({ where: { id: doc.documentId } })).not.toBeNull();
      expect(errors.join(" ")).not.toContain(key);
      expect(errors.join(" ")).toContain("STORAGE_ROOT_UNAVAILABLE");
    } finally {
      if (previousEnv === undefined) {
        delete process.env.APP_ENV;
      } else {
        process.env.APP_ENV = previousEnv;
      }
      if (previousRoot === undefined) {
        delete process.env.DOCUMENT_STORAGE_ROOT;
      } else {
        process.env.DOCUMENT_STORAGE_ROOT = previousRoot;
      }
      await fx.cleanup();
    }
  });

  it("drops a document that is deleted while extract or search publish is still committing", async () => {
    const fx = await seed(migrator);
    try {
      await migrator.organizationMembership.create({
        data: { organizationId: fx.orgId, userId: fx.userId, role: "member", status: "active" },
      });
      const key = `race-${randomUUID()}`;
      const doc = await addDocument(migrator, fx, [key]);
      const text = "исходный текст";
      await migrator.documentExtraction.create({
        data: {
          organizationId: fx.orgId,
          documentId: doc.documentId,
          documentVersionId: doc.versionIds[0]!,
          charCount: text.length,
          extractor: "test",
          textContent: text,
        },
      });
      await migrator.documentVersion.update({
        where: { id: doc.versionIds[0]! },
        data: { searchEligible: true },
      });
      await migrator.document.update({
        where: { id: doc.documentId },
        data: { status: "processing" },
      });
      const extractJobId = randomUUID();
      await migrator.aiJob.create({
        data: {
          id: extractJobId,
          organizationId: fx.orgId,
          documentId: doc.documentId,
          createdByUserId: fx.userId,
          type: EXTRACT_JOB_TYPE,
          status: "queued",
          maxAttempts: 1,
          idempotencyKey: `extract-${extractJobId}`,
        },
      });
      let extracted = false;
      const processor = new ExtractJobProcessor({
        storage: { get: async () => Buffer.from("bytes") } as unknown as LocalObjectStorage,
        extractText: async () => {
          extracted = true;
          return { ok: true, text: "новый текст", pageCount: null, extractor: "test" };
        },
        beforePersist: async () => {
          await migrator.$transaction(async (tx: PrismaTxClient) => {
            await createPrismaDocumentStore(tx).markDeletionPending(doc.documentId, {
              actorUserId: fx.userId,
              confirmerUserId: fx.confirmerId,
              requestedAt: new Date(),
              purgeAfter: new Date(),
            });
          });
        },
      });
      await processor.process(extractJobId);
      expect(extracted).toBe(true);
      expect((await migrator.document.findUnique({ where: { id: doc.documentId } }))?.status).toBe(
        "deletion_pending",
      );
      expect(
        (await migrator.documentExtraction.findUnique({ where: { documentId: doc.documentId } }))
          ?.textContent,
      ).toBe(text);
      expect(
        (await migrator.documentVersion.findUnique({ where: { id: doc.versionIds[0]! } }))
          ?.searchEligible,
      ).toBe(false);

      await migrator.document.update({
        where: { id: doc.documentId },
        data: { status: "ready" },
      });
      await migrator.documentVersion.update({
        where: { id: doc.versionIds[0]! },
        data: { searchEligible: true },
      });
      const publishJobId = randomUUID();
      await migrator.aiJob.create({
        data: {
          id: publishJobId,
          organizationId: fx.orgId,
          documentId: doc.documentId,
          createdByUserId: fx.userId,
          type: SEARCH_PUBLISH_JOB_TYPE,
          status: "queued",
          idempotencyKey: searchPublishIdempotencyKey(doc.versionIds[0]!),
        },
      });
      await new SearchPublishJobProcessor(async () => {
        await migrator.$transaction(async (tx: PrismaTxClient) => {
          await tx.document.update({
            where: { id: doc.documentId },
            data: { status: "deletion_pending" },
          });
          await tx.documentVersion.updateMany({
            where: { documentId: doc.documentId },
            data: { searchEligible: false },
          });
        });
      }).process(publishJobId);
      expect((await migrator.document.findUnique({ where: { id: doc.documentId } }))?.status).toBe(
        "deletion_pending",
      );
      expect(
        (await migrator.documentVersion.findUnique({ where: { id: doc.versionIds[0]! } }))
          ?.searchEligible,
      ).toBe(false);
      expect((await migrator.aiJob.findUnique({ where: { id: publishJobId } }))?.lastErrorCode).toBe(
        "DOCUMENT_NOT_PUBLISHABLE",
      );
    } finally {
      await fx.cleanup();
    }
  });
});

class MemoryStorage implements BlobDeleter {
  readonly calls: string[] = [];
  readonly objects: Set<string>;
  readonly failCodes = new Map<string, string>();
  plainFailure: string | null = null;
  delayMs = 0;
  onDelete: ((key: string) => Promise<void>) | null = null;

  constructor(keys: string[]) {
    this.objects = new Set(keys);
  }

  async delete(key: string): Promise<void> {
    this.calls.push(key);
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    if (this.onDelete) {
      await this.onDelete(key);
    }
    if (this.plainFailure === key) {
      throw new Error(`disk full at ${key}`);
    }
    const code = this.failCodes.get(key);
    if (code) {
      const error = new Error("storage denied");
      (error as NodeJS.ErrnoException).code = code;
      throw error;
    }
    if (!this.objects.has(key)) {
      const error = new Error("storage missing");
      (error as NodeJS.ErrnoException).code = "ENOENT";
      throw error;
    }
    this.objects.delete(key);
  }
}

interface Fixture {
  orgId: string;
  userId: string;
  confirmerId: string;
  workspaceId: string;
  cleanup: () => Promise<void>;
}

async function seed(db: PrismaClient): Promise<Fixture> {
  const orgId = randomUUID();
  const userId = randomUUID();
  const confirmerId = randomUUID();
  const workspaceId = randomUUID();
  await db.organization.create({ data: { id: orgId, name: `purge-${orgId.slice(0, 8)}` } });
  await db.user.createMany({
    data: [
      { id: userId, email: `p-${userId}@example.com`, passwordHash: "x" },
      { id: confirmerId, email: `c-${confirmerId}@example.com`, passwordHash: "x" },
    ],
  });
  await db.workspace.create({
    data: {
      id: workspaceId,
      organizationId: orgId,
      ownerUserId: userId,
      name: "purge",
      visibility: "PERSONAL",
    },
  });
  return {
    orgId,
    userId,
    confirmerId,
    workspaceId,
    async cleanup() {
      await db.organizationMembership.deleteMany({ where: { organizationId: orgId } });
      await db.auditEvent.deleteMany({ where: { organizationId: orgId } });
      await db.aiJob.deleteMany({ where: { organizationId: orgId } });
      await db.deletionJournal.deleteMany({ where: { organizationId: orgId } });
      await db.document.updateMany({
        where: { organizationId: orgId },
        data: { currentVersionId: null },
      });
      await db.documentExtraction.deleteMany({ where: { organizationId: orgId } });
      await db.documentVersion.deleteMany({ where: { organizationId: orgId } });
      await db.document.deleteMany({ where: { organizationId: orgId } });
      await db.workspace.deleteMany({ where: { organizationId: orgId } });
      await db.user.deleteMany({ where: { id: { in: [userId, confirmerId] } } });
      await db.organization.deleteMany({ where: { id: orgId } });
    },
  };
}

async function addDocument(
  db: PrismaClient,
  fx: Fixture,
  keys: string[],
): Promise<{ documentId: string; versionIds: string[] }> {
  const documentId = randomUUID();
  await db.document.create({
    data: {
      id: documentId,
      organizationId: fx.orgId,
      workspaceId: fx.workspaceId,
      title: "brief",
      status: "uploaded",
      originalFileName: "brief.txt",
      mimeType: "text/plain",
      byteSize: 4,
      checksumSha256: "abc",
      storageKey: keys[0] ?? "missing",
      uploadedByUserId: fx.userId,
    },
  });
  const versionIds: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const versionId = randomUUID();
    versionIds.push(versionId);
    await db.documentVersion.create({
      data: {
        id: versionId,
        organizationId: fx.orgId,
        documentId,
        versionNumber: versionIds.length,
        originalFileName: "brief.txt",
        mimeType: "text/plain",
        byteSize: 4,
        checksumSha256: "abc",
        storageKey: key,
        uploadedByUserId: fx.userId,
      },
    });
  }
  await db.document.update({
    where: { id: documentId },
    data: { currentVersionId: versionIds[0], status: "ready" },
  });
  return { documentId, versionIds };
}

async function confirmPending(
  db: PrismaClient,
  fx: Fixture,
  documentId: string,
  requestedAt: Date,
  purgeAfter: Date = requestedAt,
): Promise<void> {
  await db.document.update({
    where: { id: documentId },
    data: { status: "deletion_pending" },
  });
  await journal(db, fx, documentId, requestedAt, purgeAfter);
}

async function journal(
  db: PrismaClient,
  fx: Fixture,
  objectId: string,
  requestedAt: Date,
  purgeAfter: Date,
): Promise<void> {
  await db.deletionJournal.create({
    data: {
      organizationId: fx.orgId,
      objectType: "document",
      objectId,
      requestedByUserId: fx.userId,
      confirmerUserId: fx.confirmerId,
      requestedAt,
      purgeAfter,
    },
  });
}
