import { hostname } from "node:os";

import { pool } from "../src/lib/db/client";
import { processPracticeRunnerRecoveryBatch } from "../src/lib/runner/practice-recovery";
import { logWorkerBatch, runWorkerLoop } from "../src/lib/worker-loop";
import { createWorkerHealthReporter } from "./lib/worker-health";

let healthReporter: ReturnType<typeof createWorkerHealthReporter> | undefined;

async function main() {
  const pollSeconds = Number.parseInt(process.env.PRACTICE_RECOVERY_POLL_SECONDS ?? "5", 10);
  const batchSize = Number.parseInt(process.env.PRACTICE_RECOVERY_BATCH_SIZE ?? "2", 10);
  if (!Number.isInteger(pollSeconds) || pollSeconds < 2 || pollSeconds > 3_600) {
    throw new Error("PRACTICE_RECOVERY_POLL_SECONDS must be an integer from 2 to 3600.");
  }
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10) {
    throw new Error("PRACTICE_RECOVERY_BATCH_SIZE must be an integer from 1 to 10.");
  }
  const worker = `practice-recovery-${hostname().replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 60)}`;
  const once = process.argv.includes("--once");
  const reporter = createWorkerHealthReporter({ worker: "practice-runner-recovery-worker" });
  healthReporter = reporter;
  await runWorkerLoop({
    once,
    pollMs: pollSeconds * 1_000,
    runBatch: async () => {
      const report = await processPracticeRunnerRecoveryBatch({ limit: batchSize });
      logWorkerBatch("practice_runner_recovery.batch", report, { always: once, details: { worker } });
      reporter.success();
      return report;
    },
  });
}

main()
  .catch((error) => {
    healthReporter?.retry(error);
    healthReporter?.terminalFailure(error);
    console.error(JSON.stringify({
      event: "practice_runner_recovery.worker_failed",
      code: error instanceof Error ? error.name : "UNKNOWN",
    }));
    process.exitCode = 1;
  })
  .finally(() => pool.end());
