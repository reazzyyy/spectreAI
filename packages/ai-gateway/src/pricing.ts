/**
 * Reg.cloud model prices in ₽ per 1M tokens (docs/36 §7).
 * These are monitoring estimates, not billing. Re-verify against the current
 * Reg.cloud catalog before relying on them for cost reporting.
 */
const REGCLOUD_PRICING: Record<string, { input: number; output: number }> = {
  "deepseek-v4.1-flash": { input: 60, output: 105 },
  "glm-5.3": { input: 21.6, output: 72 },
  "qwen-3.8-27b": { input: 20, output: 210 },
  "qwen-3.8-flash-next": { input: 30, output: 90 },
};

export interface CostEstimate {
  amount: string;
  currency: string;
}

/** Cost in ₽ for a Reg.cloud model, or null when the model is not in the price table. */
export function estimateRegCloudCost(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
): CostEstimate | null {
  const price = REGCLOUD_PRICING[modelId];
  if (!price) {
    return null;
  }
  const amount = (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
  return { amount: amount.toFixed(8), currency: "RUB" };
}
