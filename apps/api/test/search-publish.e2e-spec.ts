import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPrismaClient, type PrismaClient } from "@spectre/db";
import { Queue, type Worker } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { OutboxPublisherService } from "../src/chat/outbox-publisher.service.js";
import { PrismaService } from "../src/db/prisma.service.js";
import {
  buildDocumentStorageKey,
  createLocalObjectStorageFromEnv,
  sha256Hex,
  type LocalObjectStorage,
} from "../src/documents/local-object-storage.js";
import {
  SEARCH_PUBLISH_JOB_TYPE,
  ensureSearchPublishJob,
} from "../src/documents/search-publish.js";
import { bullmqRedisConnection } from "../src/queue/ai-jobs.queue.js";
import { dispatchAiJob } from "../src/queue/ai-job-dispatch.js";
import { ExtractJobProcessor } from "../src/worker/extract-job.processor.js";
import { SearchPublishJobProcessor } from "../src/worker/search-publish-job.processor.js";
import { startAiJobsWorker } from "../src/worker/start-ai-jobs-worker.js";

const redisUrl = process.env.REDIS_URL?.trim() || "redis://localhost:6379";

describe("document.search_publish", () => {
  const orgId = randomUUID();
  const userId = randomUUID();
  const workspaceId = randomUUID();
  const previousStorageRoot = process.env.DOCUMENT_STORAGE_ROOT;
  let prisma: PrismaClient;
  let storage: LocalObjectStorage;

  beforeAll(async () => {
    process.env.DOCUMENT_STORAGE_ROOT = mkdtempSync(path.join(tmpdir(), "spectre-publish-"));
    prisma = createPrismaClient({ purpose: "migrator" });
    storage = createLocalObjectStorageFromEnv();
    await prisma.organization.create({
      data: { id: orgId, name: `publish-${orgId}`, status: "active" },
    });
    await prisma.user.create({
      data: {
        id: userId,
        email: `publish-${orgId}@localhost`,
        passwordHash: "synthetic-not-a-login",
        status: "active",
      },
    });
    await prisma.organizationMembership.create({
      data: { organizationId: orgId, userId, role: "owner", status: "active" },
    });
    await prisma.workspace.create({
      data: {
        id: workspaceId,
        organizationId: orgId,
        ownerUserId: userId,
        name: "publish",
        visibility: "PERSONAL",
        status: "ACTIVE",
      },
    });
  }, 30_000);

  afterAll(async () => {
    if (prisma) {
      await prisma.outboxEvent.deleteMany({ where: { organizationId: orgId } });
      await prisma.document.updateMany({
        where: { organizationId: orgId },
        data: { currentVersionId: null },
      });
      await prisma.documentExtraction.deleteMany({ where: { organizationId: orgId } });
      await prisma.documentVersion.deleteMany({ where: { organizationId: orgId } });
      await prisma.aiJob.deleteMany({ where: { organizationId: orgId } });
      await prisma.document.deleteMany({ where: { organizationId: orgId } });
      await prisma.workspace.deleteMany({ where: { organizationId: orgId } });
      await prisma.organizationMembership.deleteMany({ where: { organizationId: orgId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.organization.deleteMany({ where: { id: orgId } });
      await prisma.$disconnect();
    }
    if (previousStorageRoot === undefined) {
      delete process.env.DOCUMENT_STORAGE_ROOT;
    } else {
      process.env.DOCUMENT_STORAGE_ROOT = previousStorageRoot;
    }
  }, 30_000);

  async function createDocument(text: string): Promise<{ documentId: string; versionId: string }> {
    const bytes = Buffer.from(text, "utf8");
    const documentId = randomUUID();
    const versionId = randomUUID();
    const storageKey = buildDocumentStorageKey({ organizationId: orgId, workspaceId, documentId });
    await storage.put(storageKey, bytes);
    await prisma.document.create({
      data: {
        id: documentId,
        organizationId: orgId,
        workspaceId,
        title: "note",
        status: "uploaded",
        originalFileName: "note.txt",
        mimeType: "text/plain",
        byteSize: bytes.length,
        checksumSha256: sha256Hex(bytes),
        storageKey,
        uploadedByUserId: userId,
      },
    });
    await prisma.documentVersion.create({
      data: {
        id: versionId,
        organizationId: orgId,
        documentId,
        versionNumber: 1,
        originalFileName: "note.txt",
        mimeType: "text/plain",
        byteSize: bytes.length,
        checksumSha256: sha256Hex(bytes),
        storageKey,
        uploadedByUserId: userId,
      },
    });
    await prisma.document.update({
      where: { id: documentId },
      data: { currentVersionId: versionId },
    });
    return { documentId, versionId };
  }

  async function enqueueExtract(documentId: string): Promise<string> {
    const jobId = randomUUID();
    await prisma.aiJob.create({
      data: {
        id: jobId,
        organizationId: orgId,
        workspaceId,
        documentId,
        createdByUserId: userId,
        type: "document.extract",
        status: "queued",
        idempotencyKey: `${documentId}:extract:v1`,
        maxAttempts: 3,
      },
    });
    await prisma.document.update({
      where: { id: documentId },
      data: { status: "processing" },
    });
    return jobId;
  }

  it("leaves search off after extract, then publishes once", async () => {
    const { documentId, versionId } = await createDocument("Расторжение договором");
    const extractJobId = await enqueueExtract(documentId);
    await new ExtractJobProcessor({ storage }).process(extractJobId);

    const afterExtract = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    const document = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });
    expect(document.status).toBe("ready");
    expect(afterExtract.searchEligible).toBe(false);

    const queued = await prisma.aiJob.findMany({
      where: { organizationId: orgId, documentId, type: SEARCH_PUBLISH_JOB_TYPE },
    });
    expect(queued).toHaveLength(1);
    expect(queued[0]?.status).toBe("queued");
    const outbox = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: queued[0]?.id, eventType: SEARCH_PUBLISH_JOB_TYPE },
    });
    expect(outbox.payload).toEqual({ jobId: queued[0]?.id, type: SEARCH_PUBLISH_JOB_TYPE });

    const queueName = `search-publish-${randomUUID()}`;
    const queue = new Queue(queueName, { connection: bullmqRedisConnection(redisUrl) });
    const worker = await startAiJobsWorker({ redisUrl, queueName, concurrency: 1 });
    await worker.pause();
    try {
      const publisher = new OutboxPublisherService(prismaService(prisma), queue);
      expect(
        await publisher.publishPending(10, [SEARCH_PUBLISH_JOB_TYPE], orgId),
      ).toBe(1);
      await worker.resume();
      await waitFor(async () => {
        const row = await prisma.aiJob.findUniqueOrThrow({ where: { id: queued[0]!.id } });
        return row.status === "succeeded";
      });
    } finally {
      await closeWorker(worker, queue);
    }

    const published = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(published.searchEligible).toBe(true);
    const stillReady = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });
    expect(stillReady.status).toBe("ready");

    await new SearchPublishJobProcessor().process(queued[0]!.id);
    const jobs = await prisma.aiJob.count({
      where: { organizationId: orgId, documentId, type: SEARCH_PUBLISH_JOB_TYPE },
    });
    expect(jobs).toBe(1);
    const again = await ensureSearchPublishJob(prisma, {
      organizationId: orgId,
      workspaceId,
      documentId,
      documentVersionId: versionId,
      createdByUserId: userId,
    });
    expect(again).toEqual({ jobId: queued[0]?.id, created: false });
    expect(
      await prisma.aiJob.count({
        where: { organizationId: orgId, documentId, type: SEARCH_PUBLISH_JOB_TYPE },
      }),
    ).toBe(1);
    expect(
      (await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).searchEligible,
    ).toBe(true);
  }, 20_000);

  it("does not publish an empty extraction or a version that is no longer current", async () => {
    const empty = await createDocument("placeholder");
    await prisma.document.update({ where: { id: empty.documentId }, data: { status: "ready" } });
    await prisma.documentExtraction.create({
      data: {
        id: randomUUID(),
        organizationId: orgId,
        documentId: empty.documentId,
        documentVersionId: empty.versionId,
        charCount: 1,
        extractor: "test",
        textContent: "   ",
      },
    });
    const emptyJob = await ensureSearchPublishJob(prisma, {
      organizationId: orgId,
      workspaceId,
      documentId: empty.documentId,
      documentVersionId: empty.versionId,
      createdByUserId: userId,
    });
    await new SearchPublishJobProcessor().process(emptyJob.jobId);
    expect(
      (await prisma.documentVersion.findUniqueOrThrow({ where: { id: empty.versionId } }))
        .searchEligible,
    ).toBe(false);
    expect((await prisma.document.findUniqueOrThrow({ where: { id: empty.documentId } })).status).toBe(
      "ready",
    );
    expect((await prisma.aiJob.findUniqueOrThrow({ where: { id: emptyJob.jobId } })).lastErrorCode).toBe(
      "EMPTY_TEXT",
    );

    const stale = await createDocument("current text");
    const oldVersionId = randomUUID();
    await prisma.documentVersion.create({
      data: {
        id: oldVersionId,
        organizationId: orgId,
        documentId: stale.documentId,
        versionNumber: 0,
        originalFileName: "old.txt",
        mimeType: "text/plain",
        byteSize: 4,
        checksumSha256: "old",
        storageKey: "old",
        uploadedByUserId: userId,
      },
    });
    await prisma.document.update({ where: { id: stale.documentId }, data: { status: "ready" } });
    await prisma.documentExtraction.create({
      data: {
        id: randomUUID(),
        organizationId: orgId,
        documentId: stale.documentId,
        documentVersionId: oldVersionId,
        charCount: 12,
        extractor: "test",
        textContent: "current text",
      },
    });
    const staleJob = await ensureSearchPublishJob(prisma, {
      organizationId: orgId,
      workspaceId,
      documentId: stale.documentId,
      documentVersionId: oldVersionId,
      createdByUserId: userId,
    });
    await new SearchPublishJobProcessor().process(staleJob.jobId);
    expect(
      (await prisma.documentVersion.findUniqueOrThrow({ where: { id: oldVersionId } })).searchEligible,
    ).toBe(false);
    expect((await prisma.aiJob.findUniqueOrThrow({ where: { id: staleJob.jobId } })).lastErrorCode).toBe(
      "VERSION_NOT_CURRENT",
    );
  }, 20_000);

  it("does not publish after the uploader membership is revoked", async () => {
    const { documentId, versionId } = await createDocument("still private");
    await prisma.document.update({ where: { id: documentId }, data: { status: "ready" } });
    await prisma.documentExtraction.create({
      data: {
        id: randomUUID(),
        organizationId: orgId,
        documentId,
        documentVersionId: versionId,
        charCount: 13,
        extractor: "test",
        textContent: "still private",
      },
    });
    await prisma.organizationMembership.update({
      where: { organizationId_userId: { organizationId: orgId, userId } },
      data: { status: "revoked" },
    });
    try {
      const job = await ensureSearchPublishJob(prisma, {
        organizationId: orgId,
        workspaceId,
        documentId,
        documentVersionId: versionId,
        createdByUserId: userId,
      });
      await new SearchPublishJobProcessor().process(job.jobId);
      expect(
        (await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).searchEligible,
      ).toBe(false);
      expect((await prisma.document.findUniqueOrThrow({ where: { id: documentId } })).status).toBe(
        "ready",
      );
      expect((await prisma.aiJob.findUniqueOrThrow({ where: { id: job.jobId } })).lastErrorCode).toBe(
        "ACL_REVOKED",
      );
    } finally {
      await prisma.organizationMembership.update({
        where: { organizationId_userId: { organizationId: orgId, userId } },
        data: { status: "active" },
      });
    }
  }, 20_000);

  it("routes document.search_publish to its handler", async () => {
    const { documentId, versionId } = await createDocument("route");
    const job = await ensureSearchPublishJob(prisma, {
      organizationId: orgId,
      workspaceId,
      documentId,
      documentVersionId: versionId,
      createdByUserId: userId,
    });
    let publishCalls = 0;
    let extractCalls = 0;
    await dispatchAiJob({
      jobName: SEARCH_PUBLISH_JOB_TYPE,
      jobId: job.jobId,
      payloadType: SEARCH_PUBLISH_JOB_TYPE,
      prisma,
      extract: {
        process: async () => {
          extractCalls += 1;
        },
      },
      chat: {
        process: async () => {
          throw new Error("chat");
        },
      },
      searchPublish: {
        process: async () => {
          publishCalls += 1;
        },
      },
    });
    expect(publishCalls).toBe(1);
    expect(extractCalls).toBe(0);
  });
});

function prismaService(prisma: PrismaClient): PrismaService {
  return { migrator: prisma } as PrismaService;
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 8_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error("timed out waiting for search publish");
}

async function closeWorker(worker: Worker, queue: Queue): Promise<void> {
  await worker.close();
  await queue.obliterate({ force: true }).catch(() => undefined);
  await queue.close();
}
