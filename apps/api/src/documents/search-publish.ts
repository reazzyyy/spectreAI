import { Prisma, type PrismaClient } from "@spectre/db";
import { randomUUID } from "node:crypto";

/** AIJob.type for admitting one DocumentVersion to FTS (D-033 / D-034). */
export const SEARCH_PUBLISH_JOB_TYPE = "document.search_publish";
export const SEARCH_PUBLISH_MAX_ATTEMPTS = 3;
const SEARCH_PUBLISH_IDEMPOTENCY_VERSION = "v1";

const VERSION_KEY =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):search_publish:v1$/i;

export function searchPublishIdempotencyKey(documentVersionId: string): string {
  return `${documentVersionId}:search_publish:${SEARCH_PUBLISH_IDEMPOTENCY_VERSION}`;
}

/**
 * Version id encoded in the server-written idempotency key.
 * The queue payload does not carry it. A key that is not this shape is rejected.
 */
export function documentVersionIdFromSearchPublishKey(key: string): string | null {
  const match = VERSION_KEY.exec(key);
  return match?.[1] ?? null;
}

export interface SearchPublishEnqueueInput {
  organizationId: string;
  workspaceId: string;
  documentId: string;
  documentVersionId: string;
  createdByUserId: string;
}

/**
 * One publish job per document version (D-027). A second call returns the same row.
 * The outbox payload is jobId and type only — never extracted text.
 * Does not set searchEligible. That is the worker's job.
 */
export async function ensureSearchPublishJob(
  prisma: PrismaClient,
  input: SearchPublishEnqueueInput,
): Promise<{ jobId: string; created: boolean }> {
  const idempotencyKey = searchPublishIdempotencyKey(input.documentVersionId);
  const existing = await prisma.aiJob.findUnique({
    where: {
      organizationId_idempotencyKey: {
        organizationId: input.organizationId,
        idempotencyKey,
      },
    },
  });
  if (existing) {
    if (existing.status === "queued") {
      await ensureOutbox(prisma, existing.id, input.organizationId);
    }
    return { jobId: existing.id, created: false };
  }

  const jobId = randomUUID();
  try {
    await prisma.$transaction(async (tx: PrismaClient) => {
      await tx.aiJob.create({
        data: {
          id: jobId,
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          documentId: input.documentId,
          createdByUserId: input.createdByUserId,
          type: SEARCH_PUBLISH_JOB_TYPE,
          status: "queued",
          idempotencyKey,
          maxAttempts: SEARCH_PUBLISH_MAX_ATTEMPTS,
        },
      });
      await tx.outboxEvent.create({
        data: {
          id: randomUUID(),
          organizationId: input.organizationId,
          eventType: SEARCH_PUBLISH_JOB_TYPE,
          aggregateId: jobId,
          payload: { jobId, type: SEARCH_PUBLISH_JOB_TYPE },
        },
      });
    });
  } catch (error) {
    if (!isUniqueConflict(error)) {
      throw error;
    }
    const winner = await prisma.aiJob.findUnique({
      where: {
        organizationId_idempotencyKey: {
          organizationId: input.organizationId,
          idempotencyKey,
        },
      },
    });
    if (!winner) {
      throw error;
    }
    return { jobId: winner.id, created: false };
  }
  return { jobId, created: true };
}

async function ensureOutbox(
  prisma: PrismaClient,
  jobId: string,
  organizationId: string,
): Promise<void> {
  const pending = await prisma.outboxEvent.findFirst({
    where: { aggregateId: jobId, eventType: SEARCH_PUBLISH_JOB_TYPE, publishedAt: null },
  });
  if (pending) {
    return;
  }
  await prisma.outboxEvent.create({
    data: {
      id: randomUUID(),
      organizationId,
      eventType: SEARCH_PUBLISH_JOB_TYPE,
      aggregateId: jobId,
      payload: { jobId, type: SEARCH_PUBLISH_JOB_TYPE },
    },
  });
}

function isUniqueConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === "P2002";
}
