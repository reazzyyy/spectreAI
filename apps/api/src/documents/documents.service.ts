import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  Scope,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  DocumentAccess,
  WorkspaceAccess,
  type DocumentListPage,
  type DocumentRecord,
  type WorkspaceActor,
} from "@spectre/access";
import type { ActorContext } from "../auth/actor-context.js";
import { AuditService } from "../audit/audit.service.js";
import { PrismaService } from "../db/prisma.service.js";
import {
  isSearchQuery,
  searchWorkspaceDocuments,
  type SearchCursor,
  type SearchHit,
} from "./search-query.js";
import {
  MAX_DOCUMENTS_PER_UPLOAD,
  validateDocumentBytes,
} from "./file-limits.js";
import {
  buildDocumentStorageKey,
  LocalObjectStorage,
  newDocumentId,
  sha256Hex,
} from "./local-object-storage.js";
import { AiJobsService } from "./ai-jobs.service.js";
import { decodeMultipartFilename } from "./multipart-filename.js";
import { assertRateLimit } from "../http/rate-limit.js";

export interface UploadedDocumentFile {
  originalname: string;
  buffer: Buffer;
  size: number;
}

function toWorkspaceActor(actor: ActorContext): WorkspaceActor {
  return {
    userId: actor.userId,
    organizationId: actor.organizationId,
    orgRole: actor.orgRole,
  };
}

function titleFromFileName(fileName: string): string {
  const base = fileName.trim() || "document";
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base).slice(0, 200) || "document";
}

@Injectable({ scope: Scope.REQUEST })
export class DocumentsService {
  constructor(
    @Inject(DocumentAccess) private readonly documents: DocumentAccess,
    @Inject(WorkspaceAccess) private readonly workspaces: WorkspaceAccess,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(LocalObjectStorage) private readonly storage: LocalObjectStorage,
    @Inject(AiJobsService) private readonly aiJobs: AiJobsService,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService,
  ) {}

  async list(
    actor: ActorContext,
    workspaceId: string,
    options?: { limit?: number; cursor?: { createdAt: Date; id: string } },
  ): Promise<DocumentListPage> {
    const wsActor = toWorkspaceActor(actor);
    if (!(await this.workspaces.canReadContent(wsActor, workspaceId))) {
      throw new NotFoundException();
    }
    return this.documents.listForWorkspace(actor.organizationId, workspaceId, options);
  }

  /**
   * Full-text search inside one workspace. The query text is not logged.
   * Access is decided inside the search statement; a miss is the same 404
   * as an unknown workspace.
   */
  async search(
    actor: ActorContext,
    workspaceId: string,
    input: { q: string | undefined; limit: number; cursor?: SearchCursor },
  ): Promise<{ items: SearchHit[]; nextCursor: SearchCursor | null }> {
    if (!isSearchQuery(input.q)) {
      throw new UnprocessableEntityException();
    }
    const query = input.q;
    const page = await this.prisma.withActor(
      { userId: actor.userId, organizationId: actor.organizationId },
      (tx) =>
        searchWorkspaceDocuments(tx, {
          organizationId: actor.organizationId,
          userId: actor.userId,
          workspaceId,
          query,
          limit: input.limit,
          cursor: input.cursor,
        }),
    );
    if (!page) {
      throw new NotFoundException();
    }
    return page;
  }

  async read(actor: ActorContext, documentId: string): Promise<DocumentRecord> {
    const document = await this.documents.readForOrganization(
      actor.organizationId,
      documentId,
    );
    if (!document) {
      throw new NotFoundException();
    }
    const wsActor = toWorkspaceActor(actor);
    if (!(await this.workspaces.canReadContent(wsActor, document.workspaceId))) {
      throw new NotFoundException();
    }
    return document;
  }

  async download(
    actor: ActorContext,
    documentId: string,
  ): Promise<{ document: DocumentRecord; bytes: Buffer }> {
    const document = await this.read(actor, documentId);
    const bytes = await this.storage.get(document.storageKey);
    await this.audit?.write({
      organizationId: actor.organizationId,
      actorUserId: actor.userId,
      action: "document.download",
      objectType: "document",
      objectId: document.id,
    });
    return { document, bytes };
  }

  async uploadMany(
    actor: ActorContext,
    workspaceId: string,
    files: UploadedDocumentFile[],
  ): Promise<DocumentRecord[]> {
    await assertRateLimit("document_upload", `${actor.organizationId}:${actor.userId}`);

    if (files.length === 0 || files.length > MAX_DOCUMENTS_PER_UPLOAD) {
      throw new UnprocessableEntityException();
    }

    const wsActor = toWorkspaceActor(actor);
    if (!(await this.workspaces.canMutateContent(wsActor, workspaceId))) {
      throw new NotFoundException();
    }

    const created: DocumentRecord[] = [];
    for (const file of files) {
      created.push(await this.uploadOne(actor, workspaceId, file));
    }
    return created;
  }

  /**
   * Two-phase upload: DB `uploading` → storage put → `uploaded` → extract enqueue.
   * On storage/DB finalize failure, delete row + best-effort blob (orphan sweeper companion).
   */
  private async uploadOne(
    actor: ActorContext,
    workspaceId: string,
    file: UploadedDocumentFile,
  ): Promise<DocumentRecord> {
    const originalFileName = decodeMultipartFilename(
      (file.originalname || "").trim() || "upload.bin",
    );
    const validated = validateDocumentBytes(file.buffer, originalFileName);
    if (!validated || file.size !== file.buffer.byteLength) {
      throw new UnprocessableEntityException();
    }

    const documentId = newDocumentId();
    const storageKey = buildDocumentStorageKey({
      organizationId: actor.organizationId,
      workspaceId,
      documentId,
    });
    const checksumSha256 = sha256Hex(file.buffer);

    const pending = await this.documents.createForWorkspace(
      actor.organizationId,
      workspaceId,
      {
        id: documentId,
        title: titleFromFileName(originalFileName),
        originalFileName,
        mimeType: validated.mimeType,
        byteSize: file.buffer.byteLength,
        checksumSha256,
        storageKey,
        uploadedByUserId: actor.userId,
        status: "uploading",
      },
    );
    if (!pending) {
      throw new NotFoundException();
    }

    try {
      await this.storage.put(storageKey, file.buffer);
    } catch (error) {
      await this.documents.deleteForOrganization(actor.organizationId, documentId);
      throw error;
    }

    const finalized = await this.documents.updateStatusForOrganization(
      actor.organizationId,
      documentId,
      "uploaded",
    );
    if (!finalized) {
      await this.storage.delete(storageKey).catch(() => undefined);
      await this.documents.deleteForOrganization(actor.organizationId, documentId);
      throw new NotFoundException();
    }

    await this.aiJobs.enqueueDocumentExtract({
      organizationId: actor.organizationId,
      workspaceId,
      documentId,
      createdByUserId: actor.userId,
    });

    await this.audit?.write({
      organizationId: actor.organizationId,
      actorUserId: actor.userId,
      action: "document.upload",
      objectType: "document",
      objectId: documentId,
    });

    // Re-read after enqueue may have set processing
    return (
      (await this.documents.readForOrganization(actor.organizationId, documentId)) ??
      finalized
    );
  }
}
