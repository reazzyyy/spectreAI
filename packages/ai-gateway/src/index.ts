import {
  AiGatewayError,
  assertTransferAllowed,
  isDataClass,
  requestedExecutionMode,
  type DataClass,
  type ExecutionMode,
} from "./transfer-policy.js";
import { RegCloudProvider, type RegCloudProviderConfig } from "./regcloud-provider.js";

export const AI_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
] as const;

export type AiJobStatus = (typeof AI_JOB_STATUSES)[number];

export {
  AiGatewayError,
  assertTransferAllowed,
  classifyUntrustedText,
  DATA_CLASSES,
  isDataClass,
  requestedExecutionMode,
  type DataClass,
  type ExecutionMode,
} from "./transfer-policy.js";

export interface GenerateTextMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GenerateTextRequest {
  operationId: string;
  dataClass: DataClass;
  messages: readonly GenerateTextMessage[];
}

/** Provider-specific text result. Production `AiGateway` still returns the synthetic provider and model. */
export interface GenerateTextResult {
  text: string;
  providerId: string;
  modelId: string;
  synthetic: boolean;
  usage: {
    inputTokens: number;
    outputTokens: number;
  };
  /** Provider-native cost estimate, or null when the model price is unknown. */
  cost: { amount: string; currency: string } | null;
}

/**
 * In-process adapter used until external transfer is approved (D-012 / O-002).
 * It does not read the network and does not decide whether the text may leave
 * the process. That decision is `assertTransferAllowed`.
 */
export class SyntheticAIProvider {
  readonly providerId = "synthetic" as const;

  async generateText(request: GenerateTextRequest): Promise<GenerateTextResult> {
    const operationId = request.operationId.trim();
    if (operationId === "" || request.messages.length === 0) {
      throw new AiGatewayError("VALIDATION_ERROR", "Synthetic request is incomplete");
    }

    const inputTokens = request.messages.reduce(
      (sum, message) => sum + message.content.length,
      0,
    );
    const text = `synthetic:${operationId}:${inputTokens}`;

    return {
      text,
      providerId: "synthetic",
      modelId: "synthetic-echo",
      synthetic: true,
      usage: {
        inputTokens,
        outputTokens: text.length,
      },
      cost: { amount: "0", currency: "RUB" },
    };
  }
}

export class AiGateway {
  private readonly provider: TextGenerator;

  constructor(provider: TextGenerator = new SyntheticAIProvider()) {
    this.provider = provider;
  }

  get providerId(): string {
    return this.provider.providerId;
  }

  get externalTransferEnabled(): boolean {
    return this.provider.providerId !== "synthetic";
  }

  async generateText(
    request: GenerateTextRequest,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<GenerateTextResult> {
    if (!isDataClass(request.dataClass)) {
      throw new AiGatewayError("AI_DATA_POLICY_BLOCKED", "AI_DATA_POLICY_BLOCKED");
    }
    const mode: ExecutionMode =
      this.provider.providerId === "synthetic" ? requestedExecutionMode(env) : "external";
    assertTransferAllowed(request.dataClass, mode);
    return this.provider.generateText(request);
  }
}

interface TextGenerator {
  readonly providerId: string;
  generateText(request: GenerateTextRequest): Promise<GenerateTextResult>;
}

/**
 * Builds the production gateway from env. Reg.cloud is used only when an API key
 * is configured AND env requests external mode; otherwise the in-process
 * synthetic provider stays the default. This is the single opt-in switch for
 * external transfer.
 */
export function createGatewayFromEnv(env: NodeJS.ProcessEnv = process.env): AiGateway {
  const apiKey = env.REGCLOUD_API_KEY?.trim() ?? "";
  if (apiKey !== "" && requestedExecutionMode(env) === "external") {
    const baseUrl = env.REGCLOUD_BASE_URL?.trim() || "https://ai.reg.cloud/v1";
    const modelId = env.REGCLOUD_MODEL_ID?.trim() || "deepseek-v4.1-flash";
    return new AiGateway(new RegCloudProvider({ baseUrl, apiKey, modelId }));
  }
  return new AiGateway();
}

export { RegCloudProvider, type RegCloudProviderConfig };
export { estimateRegCloudCost, type CostEstimate } from "./pricing.js";
