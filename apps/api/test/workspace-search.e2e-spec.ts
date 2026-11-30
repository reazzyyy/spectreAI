import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { createPrismaClient, type PrismaClient } from "@spectre/db";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module.js";
import { hashPassword } from "../src/auth/password.js";
import { applyHttpMiddleware } from "../src/http/apply-http-middleware.js";

const password = "search-password";
const hitText = `Стороны подписали договор аренды. ${"абзац ".repeat(80)}`;

describe("workspace full-text search", () => {
  const orgId = randomUUID();
  const otherOrgId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const outsiderId = randomUUID();
  const teamId = randomUUID();
  const personalId = randomUUID();
  const memberRowId = randomUUID();
  const ownerEmail = `search-owner-${orgId}@localhost`;
  const memberEmail = `search-member-${orgId}@localhost`;
  const outsiderEmail = `search-out-${otherOrgId}@localhost`;

  let prisma: PrismaClient;
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let outsider: ReturnType<typeof request.agent>;
  const published: string[] = [];
  let unpublishedId = "";

  beforeAll(async () => {
    prisma = createPrismaClient({ purpose: "migrator" });
    const passwordHash = await hashPassword(password);
    await prisma.organization.createMany({
      data: [
        { id: orgId, name: `search-${orgId}`, status: "active" },
        { id: otherOrgId, name: `search-${otherOrgId}`, status: "active" },
      ],
    });
    await prisma.user.createMany({
      data: [
        { id: ownerId, email: ownerEmail, passwordHash, status: "active" },
        { id: memberId, email: memberEmail, passwordHash, status: "active" },
        { id: outsiderId, email: outsiderEmail, passwordHash, status: "active" },
      ],
    });
    await prisma.organizationMembership.createMany({
      data: [
        { organizationId: orgId, userId: ownerId, role: "owner", status: "active" },
        { organizationId: orgId, userId: memberId, role: "member", status: "active" },
        {
          organizationId: otherOrgId,
          userId: outsiderId,
          role: "owner",
          status: "active",
        },
      ],
    });
    await prisma.workspace.createMany({
      data: [
        {
          id: teamId,
          organizationId: orgId,
          ownerUserId: ownerId,
          name: "search-team",
          visibility: "TEAM",
          status: "ACTIVE",
        },
        {
          id: personalId,
          organizationId: orgId,
          ownerUserId: ownerId,
          name: "search-personal",
          visibility: "PERSONAL",
          status: "ACTIVE",
        },
      ],
    });
    await prisma.workspaceMember.create({
      data: {
        id: memberRowId,
        organizationId: orgId,
        workspaceId: teamId,
        userId: memberId,
        role: "VIEWER",
        status: "ACTIVE",
      },
    });

    const newest = new Date("2026-06-03T00:00:00.000Z");
    const middle = new Date("2026-06-02T00:00:00.000Z");
    const oldest = new Date("2026-06-01T00:00:00.000Z");
    published.push(
      await insertDocument(prisma, {
        organizationId: orgId,
        workspaceId: teamId,
        userId: ownerId,
        title: "newest",
        text: hitText,
        status: "ready",
        searchEligible: true,
        createdAt: newest,
      }),
      await insertDocument(prisma, {
        organizationId: orgId,
        workspaceId: teamId,
        userId: ownerId,
        title: "middle",
        text: hitText,
        status: "ready",
        searchEligible: true,
        createdAt: middle,
      }),
      await insertDocument(prisma, {
        organizationId: orgId,
        workspaceId: teamId,
        userId: ownerId,
        title: "oldest",
        text: hitText,
        status: "ready",
        searchEligible: true,
        createdAt: oldest,
      }),
    );
    unpublishedId = await insertDocument(prisma, {
      organizationId: orgId,
      workspaceId: teamId,
      userId: ownerId,
      title: "not-published",
      text: hitText,
      status: "ready",
      searchEligible: false,
      createdAt: newest,
    });
    for (const status of ["archived", "deleted", "deletion_pending"] as const) {
      await insertDocument(prisma, {
        organizationId: orgId,
        workspaceId: teamId,
        userId: ownerId,
        title: status,
        text: hitText,
        status,
        searchEligible: true,
        createdAt: newest,
      });
    }
    await insertDocument(prisma, {
      organizationId: orgId,
      workspaceId: personalId,
      userId: ownerId,
      title: "other-workspace",
      text: hitText,
      status: "ready",
      searchEligible: true,
      createdAt: newest,
    });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    applyHttpMiddleware(app);
    app.setGlobalPrefix("api/v1");
    await app.init();
    owner = await login(app, ownerEmail, orgId);
    member = await login(app, memberEmail, orgId);
    outsider = await login(app, outsiderEmail, otherOrgId);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (!prisma) {
      return;
    }
    const orgs = [orgId, otherOrgId];
    await prisma.session.deleteMany({ where: { organizationId: { in: orgs } } });
    await prisma.document.updateMany({
      where: { organizationId: { in: orgs } },
      data: { currentVersionId: null },
    });
    await prisma.documentExtraction.deleteMany({ where: { organizationId: { in: orgs } } });
    await prisma.documentVersion.deleteMany({ where: { organizationId: { in: orgs } } });
    await prisma.document.deleteMany({ where: { organizationId: { in: orgs } } });
    await prisma.workspaceMember.deleteMany({ where: { organizationId: { in: orgs } } });
    await prisma.workspace.deleteMany({ where: { organizationId: { in: orgs } } });
    await prisma.organizationMembership.deleteMany({ where: { organizationId: { in: orgs } } });
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, memberId, outsiderId] } } });
    await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
    await prisma.$disconnect();
  }, 30_000);

  it("returns the published current version and skips the rest", async () => {
    const response = await owner.get(`/api/v1/workspaces/${teamId}/search`).query({ q: "договор" });

    expect(response.status).toBe(200);
    const ids = response.body.items.map((item: { documentId: string }) => item.documentId);
    expect(ids).toEqual(published);
    expect(ids).not.toContain(unpublishedId);
    const body = JSON.stringify(response.body);
    expect(body).not.toContain("search-test/");
    expect(body).not.toContain(hitText);
    const first = response.body.items[0];
    expect(Object.keys(first).sort()).toEqual(
      ["createdAt", "documentId", "documentVersionId", "rank", "snippet", "title"].sort(),
    );
    expect(first.title).toBe("newest");
    expect(first.snippet.length).toBeGreaterThan(0);
    expect(first.snippet.length).toBeLessThan(hitText.length);
    expect(first.rank).toEqual(expect.any(Number));
    expect(response.body.nextCursor).toBeNull();
  });

  it("walks every hit by cursor without duplicates", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const response = await owner
        .get(`/api/v1/workspaces/${teamId}/search`)
        .query({ q: "договор", limit: "2", ...(cursor ? { cursor } : {}) });
      expect(response.status).toBe(200);
      const ids = response.body.items.map((item: { documentId: string }) => item.documentId);
      expect(ids.length).toBeGreaterThan(0);
      seen.push(...ids);
      cursor = response.body.nextCursor ?? undefined;
      if (!cursor) {
        break;
      }
    }
    expect(cursor).toBeUndefined();
    expect(seen).toEqual(published);
  });

  it("rejects an empty, nul, or oversized query", async () => {
    const path = `/api/v1/workspaces/${teamId}/search`;
    for (const q of ["", "   ", "договор\0", "д".repeat(513)]) {
      const response = await owner.get(path).query({ q });
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(JSON.stringify(response.body)).not.toContain(hitText);
    }
    const missing = await owner.get(path);
    expect(missing.status).toBe(422);
  });

  it("does not reveal a workspace the caller cannot read", async () => {
    const unknown = await owner.get(`/api/v1/workspaces/${randomUUID()}/search`).query({
      q: "договор",
    });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("NOT_FOUND");

    const personalAsMember = await member
      .get(`/api/v1/workspaces/${personalId}/search`)
      .query({ q: "договор" });
    expect(personalAsMember.status).toBe(404);

    const otherOrg = await outsider.get(`/api/v1/workspaces/${teamId}/search`).query({
      q: "договор",
    });
    expect(otherOrg.status).toBe(404);
    expect(JSON.stringify(otherOrg.body)).not.toContain("newest");

    const anonymous = await request(app.getHttpServer())
      .get(`/api/v1/workspaces/${teamId}/search`)
      .query({ q: "договор" });
    expect(anonymous.status).toBe(401);
  });

  it("stops returning hits after the member is revoked", async () => {
    const before = await member.get(`/api/v1/workspaces/${teamId}/search`).query({ q: "договор" });
    expect(before.status).toBe(200);
    expect(before.body.items).toHaveLength(3);

    await prisma.workspaceMember.update({
      where: { id: memberRowId },
      data: { status: "REVOKED" },
    });

    const after = await member.get(`/api/v1/workspaces/${teamId}/search`).query({ q: "договор" });
    expect(after.status).toBe(404);
    expect(JSON.stringify(after.body)).not.toContain("договор");
  });
});

async function login(
  app: INestApplication,
  email: string,
  organizationId: string,
): Promise<ReturnType<typeof request.agent>> {
  const agent = request.agent(app.getHttpServer());
  const response = await agent.post("/api/v1/auth/login").send({
    email,
    password,
    organizationId,
  });
  expect(response.status).toBe(200);
  return agent;
}

async function insertDocument(
  prisma: PrismaClient,
  input: {
    organizationId: string;
    workspaceId: string;
    userId: string;
    title: string;
    text: string;
    status: "ready" | "archived" | "deleted" | "deletion_pending";
    searchEligible: boolean;
    createdAt: Date;
  },
): Promise<string> {
  const documentId = randomUUID();
  const versionId = randomUUID();
  await prisma.document.create({
    data: {
      id: documentId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      title: input.title,
      status: input.status,
      originalFileName: `${input.title}.txt`,
      mimeType: "text/plain",
      byteSize: input.text.length,
      checksumSha256: "a".repeat(64),
      storageKey: `search-test/${documentId}`,
      uploadedByUserId: input.userId,
      createdAt: input.createdAt,
    },
  });
  await prisma.documentVersion.create({
    data: {
      id: versionId,
      organizationId: input.organizationId,
      documentId,
      versionNumber: 1,
      originalFileName: `${input.title}.txt`,
      mimeType: "text/plain",
      byteSize: input.text.length,
      checksumSha256: "a".repeat(64),
      storageKey: `search-test/${documentId}`,
      uploadedByUserId: input.userId,
      searchEligible: input.searchEligible,
      createdAt: input.createdAt,
    },
  });
  await prisma.document.update({
    where: { id: documentId },
    data: { currentVersionId: versionId },
  });
  await prisma.documentExtraction.create({
    data: {
      organizationId: input.organizationId,
      documentId,
      documentVersionId: versionId,
      charCount: input.text.length,
      extractor: "plain",
      textContent: input.text,
    },
  });
  return documentId;
}
