import { createPrismaClient, withActorContext, type PrismaClient } from "@spectre/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { AiUsageService } from "../src/ai/ai-usage.service.js";
import { PrismaService } from "../src/db/prisma.service.js";

interface SeedGeneration {
  providerId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  cost: string;
  costCurrency: string;
}

describe("ai usage report", () => {
  const orgA = randomUUID();
  const orgB = randomUUID();
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const workspaceA = randomUUID();
  const workspaceB = randomUUID();
  const conversationA = randomUUID();
  const conversationB = randomUUID();

  let prisma: PrismaClient;
  let prismaService: PrismaService;

  beforeAll(async () => {
    prisma = createPrismaClient({ purpose: "migrator" });
    await prisma.organization.createMany({
      data: [
        { id: orgA, name: `usage-a-${orgA}` },
        { id: orgB, name: `usage-b-${orgB}` },
      ],
    });
    await prisma.user.createMany({
      data: [
        {
          id: ownerA,
          email: `ua-${orgA}@localhost`,
          passwordHash: "synthetic-not-a-login",
          status: "active",
        },
        {
          id: ownerB,
          email: `ub-${orgB}@localhost`,
          passwordHash: "synthetic-not-a-login",
          status: "active",
        },
      ],
    });
    await prisma.workspace.createMany({
      data: [
        {
          id: workspaceA,
          organizationId: orgA,
          ownerUserId: ownerA,
          name: "ws-a",
          visibility: "PERSONAL",
          status: "ACTIVE",
        },
        {
          id: workspaceB,
          organizationId: orgB,
          ownerUserId: ownerB,
          name: "ws-b",
          visibility: "PERSONAL",
          status: "ACTIVE",
        },
      ],
    });
    await prisma.organizationMembership.createMany({
      data: [
        { organizationId: orgA, userId: ownerA, role: "owner", status: "active" },
        { organizationId: orgB, userId: ownerB, role: "owner", status: "active" },
      ],
    });
    await prisma.conversation.createMany({
      data: [
        {
          id: conversationA,
          organizationId: orgA,
          workspaceId: workspaceA,
          ownerUserId: ownerA,
          createdByUserId: ownerA,
          visibility: "PRIVATE",
          status: "ACTIVE",
        },
        {
          id: conversationB,
          organizationId: orgB,
          workspaceId: workspaceB,
          ownerUserId: ownerB,
          createdByUserId: ownerB,
          visibility: "PRIVATE",
          status: "ACTIVE",
        },
      ],
    });

    await seedGeneration(orgA, conversationA, {
      providerId: "synthetic",
      modelId: "synthetic-echo",
      inputTokens: 100,
      outputTokens: 50,
      durationMs: 250,
      cost: "0",
      costCurrency: "RUB",
    });
    await seedGeneration(orgA, conversationA, {
      providerId: "regcloud",
      modelId: "deepseek-v4.1-flash",
      inputTokens: 300,
      outputTokens: 80,
      durationMs: 900,
      cost: "0.000024",
      costCurrency: "RUB",
    });
    await seedGeneration(orgB, conversationB, {
      providerId: "regcloud",
      modelId: "deepseek-v4.1-flash",
      inputTokens: 999,
      outputTokens: 999,
      durationMs: 5000,
      cost: "0.00099999",
      costCurrency: "RUB",
    });

    prismaService = new PrismaService();
  }, 30_000);

  afterAll(async () => {
    if (prismaService) {
      await prismaService.onModuleDestroy();
    }
    if (!prisma) {
      return;
    }
    await prisma.aiGeneration.deleteMany({ where: { organizationId: { in: [orgA, orgB] } } });
    await prisma.message.deleteMany({ where: { organizationId: { in: [orgA, orgB] } } });
    await prisma.conversation.deleteMany({ where: { organizationId: { in: [orgA, orgB] } } });
    await prisma.workspace.deleteMany({ where: { organizationId: { in: [orgA, orgB] } } });
    await prisma.organizationMembership.deleteMany({
      where: { organizationId: { in: [orgA, orgB] } },
    });
    await prisma.user.deleteMany({ where: { id: { in: [ownerA, ownerB] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
    await prisma.$disconnect();
  }, 30_000);

  async function seedGeneration(
    organizationId: string,
    conversationId: string,
    input: SeedGeneration,
  ): Promise<void> {
    const messageId = randomUUID();
    const generationId = randomUUID();
    await prisma.message.create({
      data: {
        id: messageId,
        organizationId,
        conversationId,
        role: "user",
        content: "usage-fixture",
        createdByUserId: null,
      },
    });
    await prisma.aiGeneration.create({
      data: {
        id: generationId,
        organizationId,
        conversationId,
        userMessageId: messageId,
        generationNumber: 1,
        status: "succeeded",
        providerId: input.providerId,
        modelId: input.modelId,
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        durationMs: input.durationMs,
        cost: input.cost,
        costCurrency: input.costCurrency,
        startedAt: new Date(),
        completedAt: new Date(),
      },
    });
  }

  it("aggregates succeeded generations per model within the actor's organization", async () => {
    const service = new AiUsageService(prismaService);
    const actor = { userId: ownerA, organizationId: orgA, orgRole: "owner" as const };
    const now = Date.now();
    const window = { from: new Date(now - 3_600_000), to: new Date(now + 3_600_000) };

    const items = await service.usageByModel(actor, window);

    const byModel = new Map(items.map((item) => [item.modelId, item]));
    expect(byModel.size).toBe(2);

    const synthetic = byModel.get("synthetic-echo");
    expect(synthetic).toMatchObject({
      providerId: "synthetic",
      requests: 1,
      inputTokens: 100,
      outputTokens: 50,
      durationMsAvg: 250,
      cost: "0",
      costCurrency: "RUB",
    });

    const deepseek = byModel.get("deepseek-v4.1-flash");
    expect(deepseek).toMatchObject({
      providerId: "regcloud",
      requests: 1,
      inputTokens: 300,
      outputTokens: 80,
      durationMsAvg: 900,
      cost: "0.000024",
      costCurrency: "RUB",
    });
  });

  it("does not leak another organization's usage", async () => {
    const service = new AiUsageService(prismaService);
    const actor = { userId: ownerA, organizationId: orgA, orgRole: "owner" as const };
    const now = Date.now();
    const window = { from: new Date(now - 3_600_000), to: new Date(now + 3_600_000) };

    const items = await service.usageByModel(actor, window);
    const totalInput = items.reduce((sum, item) => sum + item.inputTokens, 0);

    expect(totalInput).toBe(400);
    expect(items.every((item) => item.requests === 1)).toBe(true);
  });

  it("RLS blocks reading usage rows from another organization", async () => {
    const runtime = createPrismaClient({ purpose: "runtime" });
    try {
      const visible = await withActorContext(
        runtime,
        { userId: ownerA, organizationId: orgA },
        async (tx): Promise<Array<{ organizationId: string }>> =>
          tx.aiGeneration.findMany({
            where: { modelId: "deepseek-v4.1-flash" },
            select: { organizationId: true },
          }),
      );
      expect(visible.every((row) => row.organizationId === orgA)).toBe(true);
      expect(visible.some((row) => row.organizationId === orgB)).toBe(false);
    } finally {
      await runtime.$disconnect();
    }
  });
});
