import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Query,
  UnauthorizedException,
  UnprocessableEntityException,
  UseGuards,
} from "@nestjs/common";
import { AiGateway, AiGatewayError, classifyUntrustedText } from "@spectre/ai-gateway";
import { ACTOR_CONTEXT, type ActorContext } from "../auth/actor-context.js";
import { ActorGuard } from "../auth/actor.guard.js";
import { assertRateLimit } from "../http/rate-limit.js";
import { AiUsageService } from "./ai-usage.service.js";
import { parseSyntheticGenerate } from "./parse-synthetic-generate.js";
import { parseUsageWindow } from "./parse-usage-window.js";

@Controller("ai")
export class AiController {
  constructor(
    @Inject(AiGateway) private readonly gateway: AiGateway,
    @Inject(AiUsageService) private readonly usageService: AiUsageService,
    @Inject(ACTOR_CONTEXT) private readonly actor: ActorContext | null,
  ) {}

  private requireActor(): ActorContext {
    if (!this.actor) {
      throw new UnauthorizedException();
    }
    return this.actor;
  }

  @Get("provider")
  provider(): { providerId: string; externalTransferEnabled: boolean } {
    return {
      providerId: this.gateway.providerId,
      externalTransferEnabled: this.gateway.externalTransferEnabled,
    };
  }

  @Get("usage")
  @UseGuards(ActorGuard)
  async usage(
    @Query("from") fromRaw?: string,
    @Query("to") toRaw?: string,
  ) {
    const actor = this.requireActor();
    const window = parseUsageWindow(fromRaw, toRaw);
    if (!window) {
      throw new UnprocessableEntityException();
    }
    const items = await this.usageService.usageByModel(actor, window);
    return { from: window.from, to: window.to, items };
  }

  @Post("generate")
  @HttpCode(HttpStatus.OK)
  @UseGuards(ActorGuard)
  async generate(@Body() body: unknown) {
    if (!this.actor) {
      throw new UnauthorizedException();
    }
    await assertRateLimit(
      "ai_generate",
      `${this.actor.organizationId}:${this.actor.userId}`,
    );

    const input = parseSyntheticGenerate(body);
    if (!input) {
      throw new UnprocessableEntityException();
    }

    try {
      const result = await this.gateway.generateText({
        operationId: input.operationId,
        dataClass: classifyUntrustedText(),
        messages: [{ role: "user", content: input.content }],
      });
      return {
        providerId: result.providerId,
        modelId: result.modelId,
        synthetic: result.synthetic,
        text: result.text,
      };
    } catch (error) {
      if (
        error instanceof AiGatewayError &&
        (error.code === "AI_DATA_POLICY_BLOCKED" || error.code === "AI_TRANSFER_BLOCKED")
      ) {
        throw new ForbiddenException({ code: error.code });
      }
      throw error;
    }
  }
}
