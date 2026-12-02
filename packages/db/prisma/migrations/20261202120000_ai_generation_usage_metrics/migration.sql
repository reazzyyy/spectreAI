-- Phase: AI usage metrics (owner monitoring request). Persist token counts,
-- duration, and cost on AiGeneration for thin cost/speed reporting (docs/25 §10).
-- No RLS change: columns inherit the ai_generations chat ACL, and spectre_app
-- already holds table-level SELECT/INSERT/UPDATE/DELETE on ai_generations.
-- Cost stays 0 (synthetic) until O-002; external cost lands with a price table.

ALTER TABLE "ai_generations"
  ADD COLUMN "input_tokens" INTEGER,
  ADD COLUMN "output_tokens" INTEGER,
  ADD COLUMN "duration_ms" INTEGER,
  ADD COLUMN "cost" DECIMAL(18, 8),
  ADD COLUMN "cost_currency" TEXT;
