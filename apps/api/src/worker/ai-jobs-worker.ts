/**
 * Shared BullMQ entrypoint for document.extract, chat.generate, and document.search_publish.
 * Run: `pnpm --filter @spectre/api worker:ai`
 * Invalid AI config refuses to start. A valid RegCloud opt-in does not switch
 * ChatJobProcessor off Synthetic until QR2-S05. Does not log document text, prompts, or keys.
 */
import { AiGatewayError } from "@spectre/ai-gateway";
import { runAiJobsWorker } from "./start-ai-jobs-worker.js";

runAiJobsWorker().catch((error: unknown) => {
  const code =
    error instanceof AiGatewayError
      ? error.code
      : error instanceof Error
        ? error.name
        : "WORKER_FAILED";
  console.error(code);
  process.exit(1);
});
