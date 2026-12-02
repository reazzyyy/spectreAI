import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@spectre/db";
import type { ActorContext } from "../auth/actor-context.js";
import { PrismaService } from "../db/prisma.service.js";

export interface AiUsageRow {
  providerId: string;
  modelId: string;
  costCurrency: string | null;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  durationMsAvg: number | null;
  /** Sum of provider-native cost over the window, as a decimal string. */
  cost: string;
}

interface UsageAccumulator {
  providerId: string;
  modelId: string;
  costCurrency: string | null;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  durationMsTotal: number;
  durationMsCount: number;
  cost: Prisma.Decimal;
}

/**
 * Thin cost/speed report over succeeded AiGeneration rows (docs/25 §10).
 * Aggregates per (provider, model, currency); the actor's organization is
 * enforced by both the where clause and the RLS GUC. No prompt or response text
 * is ever read or returned.
 */
@Injectable()
export class AiUsageService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async usageByModel(
    actor: ActorContext,
    window: { from: Date; to: Date },
  ): Promise<AiUsageRow[]> {
    const rows = await this.prisma.withActor(
      actor,
      async (
        tx,
      ): Promise<
        Array<{
          providerId: string | null;
          modelId: string | null;
          costCurrency: string | null;
          inputTokens: number | null;
          outputTokens: number | null;
          durationMs: number | null;
          cost: Prisma.Decimal | null;
        }>> =>
        tx.aiGeneration.findMany({
          where: {
            organizationId: actor.organizationId,
            status: "succeeded",
            completedAt: { gte: window.from, lte: window.to },
            providerId: { not: null },
            modelId: { not: null },
          },
          select: {
            providerId: true,
            modelId: true,
            costCurrency: true,
            inputTokens: true,
            outputTokens: true,
            durationMs: true,
            cost: true,
          },
        }),
    );

    const byKey = new Map<string, UsageAccumulator>();
    for (const row of rows) {
      const key = `${row.providerId}\u0000${row.modelId}\u0000${row.costCurrency ?? ""}`;
      let entry = byKey.get(key);
      if (!entry) {
        entry = {
          providerId: row.providerId ?? "unknown",
          modelId: row.modelId ?? "unknown",
          costCurrency: row.costCurrency,
          requests: 0,
          inputTokens: 0,
          outputTokens: 0,
          durationMsTotal: 0,
          durationMsCount: 0,
          cost: new Prisma.Decimal(0),
        };
        byKey.set(key, entry);
      }
      entry.requests += 1;
      entry.inputTokens += row.inputTokens ?? 0;
      entry.outputTokens += row.outputTokens ?? 0;
      if (row.durationMs != null) {
        entry.durationMsTotal += row.durationMs;
        entry.durationMsCount += 1;
      }
      if (row.cost != null) {
        entry.cost = entry.cost.plus(row.cost);
      }
    }

    return [...byKey.values()]
      .map((entry) => ({
        providerId: entry.providerId,
        modelId: entry.modelId,
        costCurrency: entry.costCurrency,
        requests: entry.requests,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        durationMsAvg:
          entry.durationMsCount > 0 ? entry.durationMsTotal / entry.durationMsCount : null,
        cost: entry.cost.toString(),
      }))
      .sort((left, right) => right.requests - left.requests);
  }
}
