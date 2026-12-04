import {
  isActiveOrganizationMembership,
  mayMutateWorkspaceContent,
} from "@spectre/access";
import { createPrismaClient, type PrismaClient } from "@spectre/db";
import {
  documentVersionIdFromSearchPublishKey,
  SEARCH_PUBLISH_JOB_TYPE,
} from "../documents/search-publish.js";
import {
  AiJobDispatchError,
  failAiJob,
  JOB_NOT_FOUND,
  JOB_TYPE_MISMATCH,
} from "../queue/ai-job-dispatch.js";

const TERMINAL_STATUSES = new Set(["succeeded", "cancelled", "failed", "timed_out"]);

/**
 * document.search_publish handler. Sets DocumentVersion.searchEligible for the
 * version named by the idempotency key. Extract must not do this (D-034).
 * A failed publish leaves the document ready and the flag false.
 * Does not log extracted text.
 */
export class SearchPublishJobProcessor {
  /**
   * Test seam. Runs after the status read and before the search flag write,
   * so a deletion committed on another connection is visible to the UPDATE.
   */
  constructor(private readonly beforeFlag?: () => Promise<void>) {}

  async process(jobId: string): Promise<void> {
    const prisma = createPrismaClient({ purpose: "migrator" });
    try {
      const aiJob = await prisma.aiJob.findUnique({ where: { id: jobId } });
      if (!aiJob) {
        throw new AiJobDispatchError(JOB_NOT_FOUND);
      }
      if (TERMINAL_STATUSES.has(aiJob.status)) {
        return;
      }
      if (aiJob.type !== SEARCH_PUBLISH_JOB_TYPE) {
        await failAiJob(prisma, jobId, JOB_TYPE_MISMATCH);
        return;
      }

      const claimed = await prisma.aiJob.updateMany({
        where: {
          id: jobId,
          type: SEARCH_PUBLISH_JOB_TYPE,
          status: { in: ["queued", "running"] },
        },
        data: {
          status: "running",
          startedAt: new Date(),
          attemptCount: { increment: 1 },
        },
      });
      if (claimed.count !== 1) {
        return;
      }

      const running = await prisma.aiJob.findUniqueOrThrow({ where: { id: jobId } });
      if (running.attemptCount > running.maxAttempts) {
        await this.fail(prisma, jobId, "timed_out");
        return;
      }

      const code = await this.publish(prisma, running);
      if (code) {
        await this.fail(prisma, jobId, code);
      }
    } finally {
      await prisma.$disconnect();
    }
  }

  /**
   * Returns a permanent error code, or null when the job was marked succeeded.
   * The document status is not changed. A repeat of an already eligible version
   * only completes the job.
   */
  private async publish(
    prisma: PrismaClient,
    job: {
      id: string;
      organizationId: string;
      documentId: string | null;
      createdByUserId: string;
      idempotencyKey: string;
    },
  ): Promise<string | null> {
    const versionId = documentVersionIdFromSearchPublishKey(job.idempotencyKey);
    if (!versionId || !job.documentId) {
      return "VERSION_MISSING";
    }
    const documentId = job.documentId;

    return prisma.$transaction(async (tx: PrismaClient) => {
      const document = await tx.document.findFirst({
        where: { id: documentId, organizationId: job.organizationId },
      });
      if (!document) {
        return "DOCUMENT_NOT_FOUND";
      }
      if (document.status !== "ready") {
        return "DOCUMENT_NOT_PUBLISHABLE";
      }
      if (document.currentVersionId !== versionId) {
        return "VERSION_NOT_CURRENT";
      }
      if (
        !(await this.actorMayPublish(tx, {
          userId: job.createdByUserId,
          organizationId: job.organizationId,
          workspaceId: document.workspaceId,
        }))
      ) {
        return "ACL_REVOKED";
      }

      const extraction = await tx.documentExtraction.findFirst({
        where: {
          documentVersionId: versionId,
          organizationId: job.organizationId,
          documentId: document.id,
        },
      });
      if (!extraction || extraction.textContent.trim() === "") {
        return extraction ? "EMPTY_TEXT" : "EXTRACTION_MISSING";
      }
      if (this.beforeFlag) {
        await this.beforeFlag();
      }

      const flagged = await tx.$executeRaw`
        UPDATE document_versions AS dv
        SET search_eligible = true
        FROM documents AS d
        WHERE dv.id = ${versionId}::uuid
          AND dv.organization_id = ${job.organizationId}::uuid
          AND d.id = dv.document_id
          AND d.organization_id = dv.organization_id
          AND d.current_version_id = dv.id
          AND d.status::text = 'ready'
      `;
      if (flagged !== 1) {
        return "DOCUMENT_NOT_PUBLISHABLE";
      }
      await tx.aiJob.updateMany({
        where: { id: job.id, status: "running" },
        data: {
          status: "succeeded",
          completedAt: new Date(),
          lastErrorCode: null,
        },
      });
      return null;
    });
  }

  private async actorMayPublish(
    prisma: PrismaClient,
    input: { userId: string; organizationId: string; workspaceId: string },
  ): Promise<boolean> {
    const membership = await prisma.organizationMembership.findUnique({
      where: {
        organizationId_userId: {
          organizationId: input.organizationId,
          userId: input.userId,
        },
      },
    });
    if (!isActiveOrganizationMembership(membership?.status)) {
      return false;
    }

    const workspace = await prisma.workspace.findFirst({
      where: { id: input.workspaceId, organizationId: input.organizationId },
    });
    if (!workspace) {
      return false;
    }
    if (workspace.ownerUserId === input.userId) {
      return mayMutateWorkspaceContent("OWNER");
    }
    if (workspace.visibility !== "TEAM") {
      return false;
    }
    const member = await prisma.workspaceMember.findFirst({
      where: { workspaceId: workspace.id, userId: input.userId, status: "ACTIVE" },
    });
    const role =
      member?.role === "OWNER" || member?.role === "EDITOR" || member?.role === "VIEWER"
        ? member.role
        : null;
    return mayMutateWorkspaceContent(role);
  }

  private async fail(prisma: PrismaClient, jobId: string, code: string): Promise<void> {
    await prisma.aiJob.updateMany({
      where: { id: jobId, status: "running" },
      data: {
        status: "failed",
        lastErrorCode: code,
        completedAt: new Date(),
      },
    });
  }
}
