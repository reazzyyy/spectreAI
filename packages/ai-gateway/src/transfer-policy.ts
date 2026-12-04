/** Product data classes (docs/03). `synthetic_fixture` is a harness marker, not a client field. */
export const DATA_CLASSES = ["D0", "D1", "D2", "D3", "D4", "synthetic_fixture"] as const;

export type DataClass = (typeof DATA_CLASSES)[number];

export type ExecutionMode = "synthetic" | "external";

/** The only Reg.cloud origin the process may call. Any other base URL is a startup or request error. */
export const REGCLOUD_ALLOWED_BASE_URL = "https://ai.reg.cloud/v1";

const DEFAULT_REGCLOUD_MODEL_ID = "deepseek-v4.1-flash";
const MODEL_ID_PATTERN = /^[A-Za-z0-9._-]{1,200}$/;

export class AiGatewayError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AiGatewayError";
    this.code = code;
  }
}

/**
 * Chat text and posted generate text are correspondence (D3).
 * The label is chosen on the server. A client `dataClass` field is not an input.
 * Pasted documents, secrets, and other sensitive text inside a free-text message
 * stay D3. This function does not detect them.
 */
export function classifyUntrustedText(): "D3" {
  return "D3";
}

export function isDataClass(value: string): value is DataClass {
  return (DATA_CLASSES as readonly string[]).includes(value);
}

export type AiRoutingDiagnosticCode =
  | "none"
  | "key_without_external_request"
  | "external_request_without_key";

/**
 * Requested mode is what the flags ask for. Actual mode is what the assembled
 * gateway will do. The API key is never part of this snapshot.
 */
export interface AiRouting {
  requestedMode: ExecutionMode;
  actualMode: ExecutionMode;
  actualProvider: "synthetic" | "regcloud";
  diagnosticCode: AiRoutingDiagnosticCode;
}

export interface RegCloudConnection {
  baseUrl: string;
  apiKey: string;
  modelId: string;
}

interface LoadedAiRouting {
  routing: AiRouting;
  regcloud: RegCloudConnection | null;
}

function normalizedFlag(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function invalidConfig(): never {
  throw new AiGatewayError("AI_CONFIG_INVALID", "AI_CONFIG_INVALID");
}

/** `AI_EXECUTION_MODE` is only unset, synthetic, or external. */
function parseExecutionMode(env: NodeJS.ProcessEnv): "unset" | ExecutionMode {
  const value = normalizedFlag(env.AI_EXECUTION_MODE);
  if (value === "") {
    return "unset";
  }
  if (value === "synthetic" || value === "external") {
    return value;
  }
  return invalidConfig();
}

/** `AI_PROVIDER` is only unset, synthetic, or regcloud. It is not an execution-mode flag. */
function parseProviderName(env: NodeJS.ProcessEnv): "unset" | "synthetic" | "regcloud" {
  const value = normalizedFlag(env.AI_PROVIDER);
  if (value === "") {
    return "unset";
  }
  if (value === "synthetic" || value === "regcloud") {
    return value;
  }
  return invalidConfig();
}

function parseBaseUrl(env: NodeJS.ProcessEnv): string {
  const raw = (env.REGCLOUD_BASE_URL ?? "").trim();
  if (raw === "") {
    return REGCLOUD_ALLOWED_BASE_URL;
  }
  if (raw !== REGCLOUD_ALLOWED_BASE_URL) {
    return invalidConfig();
  }
  return raw;
}

function parseModelId(env: NodeJS.ProcessEnv): string {
  const raw = (env.REGCLOUD_MODEL_ID ?? "").trim();
  if (raw === "") {
    return DEFAULT_REGCLOUD_MODEL_ID;
  }
  if (!MODEL_ID_PATTERN.test(raw)) {
    return invalidConfig();
  }
  return raw;
}

/**
 * Validates env once. Does not read the network.
 * Conflicting or unknown flags throw `AI_CONFIG_INVALID` with no URL, key, or text.
 * A partial opt-in stays synthetic and sets `diagnosticCode`.
 */
export function loadAiRouting(env: NodeJS.ProcessEnv = process.env): LoadedAiRouting {
  const execution = parseExecutionMode(env);
  const provider = parseProviderName(env);
  const baseUrl = parseBaseUrl(env);
  const modelId = parseModelId(env);
  const apiKey = (env.REGCLOUD_API_KEY ?? "").trim();

  const requestsExternal = execution === "external" || provider === "regcloud";
  const requestsSynthetic = execution === "synthetic" || provider === "synthetic";
  if (requestsExternal && requestsSynthetic) {
    return invalidConfig();
  }

  const requestedMode: ExecutionMode = requestsExternal ? "external" : "synthetic";
  let actualMode: ExecutionMode = "synthetic";
  let diagnosticCode: AiRoutingDiagnosticCode = "none";
  if (requestedMode === "external" && apiKey !== "") {
    actualMode = "external";
  } else if (requestedMode === "external") {
    diagnosticCode = "external_request_without_key";
  } else if (apiKey !== "") {
    diagnosticCode = "key_without_external_request";
  }

  const routing: AiRouting = {
    requestedMode,
    actualMode,
    actualProvider: actualMode === "external" ? "regcloud" : "synthetic",
    diagnosticCode,
  };
  return {
    routing,
    regcloud:
      actualMode === "external" ? { baseUrl, apiKey, modelId } : null,
  };
}

/** Public routing snapshot. Never includes the API key. */
export function resolveAiRouting(env: NodeJS.ProcessEnv = process.env): AiRouting {
  return loadAiRouting(env).routing;
}

function diagnosticPhrase(code: AiRoutingDiagnosticCode): string {
  if (code === "key_without_external_request") {
    return " reason=REGCLOUD_API_KEY is set but external mode was not requested";
  }
  if (code === "external_request_without_key") {
    return " reason=external mode was requested but REGCLOUD_API_KEY is empty";
  }
  return "";
}

/** One line for the API process. It does not describe the chat worker. */
export function formatApiAiRouting(routing: AiRouting): string {
  return (
    `API gateway actual=${routing.actualMode} requested=${routing.requestedMode} ` +
    `provider=${routing.actualProvider}${diagnosticPhrase(routing.diagnosticCode)}. ` +
    "Not the chat worker. External POST /ai/generate is a technical trial until QR2-S04 and QR2-S05, not a user pilot."
  );
}

/** One line for the worker process. It does not describe the API gateway. */
export function formatWorkerAiRouting(routing: AiRouting, chatProviderId: string): string {
  return (
    `Worker config requested=${routing.requestedMode} configActual=${routing.actualMode}` +
    `${diagnosticPhrase(routing.diagnosticCode)}. ` +
    `ChatJobProcessor route=${chatProviderId}. Not the API gateway.`
  );
}

/**
 * External transfer is D3 on an already constructed RegCloud gateway (D-046).
 * Synthetic in-process still accepts every known class, including D4 and
 * `synthetic_fixture`. Unknown classes are rejected by the caller via `isDataClass`.
 *
 * Residual risk: a person can paste a document or a secret into chat text.
 * The server still labels that text D3. This check is not DLP and does not
 * inspect message content.
 */
export function assertTransferAllowed(dataClass: DataClass, mode: ExecutionMode): void {
  if (!isDataClass(dataClass)) {
    throw new AiGatewayError("AI_DATA_POLICY_BLOCKED", "AI_DATA_POLICY_BLOCKED");
  }
  if (mode === "synthetic" || dataClass === "D3") {
    return;
  }
  throw new AiGatewayError("AI_DATA_POLICY_BLOCKED", "AI_DATA_POLICY_BLOCKED");
}
