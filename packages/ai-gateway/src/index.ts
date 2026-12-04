import {
  AiGatewayError,
  assertTransferAllowed,
  isDataClass,
  loadAiRouting,
  type AiRouting,
  type DataClass,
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
  formatApiAiRouting,
  formatWorkerAiRouting,
  isDataClass,
  REGCLOUD_ALLOWED_BASE_URL,
  resolveAiRouting,
  type AiRouting,
  type AiRoutingDiagnosticCode,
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

/** Provider-specific text result. The factory chooses synthetic or RegCloud; the result reports that provider. */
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
 * In-process adapter. It does not read the network and does not decide whether
 * text may leave the process. That decision is `assertTransferAllowed` plus
 * the class of provider the factory actually constructed.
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

type AllowedProvider = SyntheticAIProvider | RegCloudProvider;

function implicitRouting(provider: AllowedProvider): AiRouting {
  const external = provider instanceof RegCloudProvider;
  return {
    requestedMode: external ? "external" : "synthetic",
    actualMode: external ? "external" : "synthetic",
    actualProvider: external ? "regcloud" : "synthetic",
    diagnosticCode: "none",
  };
}

/**
 * Production gateway. The factory constructs only SyntheticAIProvider or
 * RegCloudProvider. A string `providerId` on some other object is not a provider.
 * `generateText` uses the instance captured here and does not read `process.env`.
 */
export class AiGateway {
  private readonly provider: AllowedProvider;
  readonly routing: AiRouting;

  constructor(provider: AllowedProvider = new SyntheticAIProvider(), routing?: AiRouting) {
    if (!(provider instanceof SyntheticAIProvider || provider instanceof RegCloudProvider)) {
      throw new AiGatewayError("AI_PROVIDER_NOT_ALLOWED", "AI_PROVIDER_NOT_ALLOWED");
    }
    this.provider = provider;
    this.routing = routing ?? implicitRouting(provider);
  }

  get providerId(): string {
    return this.provider.providerId;
  }

  get externalTransferEnabled(): boolean {
    return this.provider instanceof RegCloudProvider;
  }

  async generateText(request: GenerateTextRequest): Promise<GenerateTextResult> {
    if (!isDataClass(request.dataClass)) {
      throw new AiGatewayError("AI_DATA_POLICY_BLOCKED", "AI_DATA_POLICY_BLOCKED");
    }
    const mode = this.provider instanceof RegCloudProvider ? "external" : "synthetic";
    assertTransferAllowed(request.dataClass, mode);
    return this.provider.generateText(request);
  }
}

/**
 * Builds the API gateway from env. RegCloud is constructed only for a complete,
 * valid external opt-in. The chat worker must not use this for ChatJobProcessor
 * until QR2-S05.
 */
export function createGatewayFromEnv(env: NodeJS.ProcessEnv = process.env): AiGateway {
  const loaded = loadAiRouting(env);
  if (loaded.regcloud) {
    return new AiGateway(new RegCloudProvider(loaded.regcloud), loaded.routing);
  }
  return new AiGateway(new SyntheticAIProvider(), loaded.routing);
}

export { RegCloudProvider, type RegCloudProviderConfig };
export { estimateRegCloudCost, type CostEstimate } from "./pricing.js";
