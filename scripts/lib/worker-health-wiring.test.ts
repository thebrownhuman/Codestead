import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const source = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

const WORKERS = [
  ["mail-worker", "scripts/process-outbox.ts"],
  ["reward-worker", "scripts/process-rewards.ts"],
  ["regrade-worker", "scripts/process-assessment-regrades.ts"],
  ["exam-finalization-worker", "scripts/process-exam-finalizations.ts"],
  ["practice-runner-recovery-worker", "scripts/process-practice-runner-recoveries.ts"],
  ["project-review-correction-worker", "scripts/process-project-review-corrections.ts"],
  ["scan-worker", "scripts/scan-uploads.ts"],
  ["file-erasure-worker", "scripts/process-file-erasures.ts"],
] as const;

function composeService(compose: string, name: string, nextName: string | undefined) {
  const start = compose.indexOf(`  ${name}:`);
  expect(start, `${name} is absent from Compose`).toBeGreaterThan(-1);
  const end = nextName ? compose.indexOf(`\n  ${nextName}:`, start + 1) : compose.length;
  expect(end, `${name} Compose boundary is absent`).toBeGreaterThan(start);
  return compose.slice(start, end);
}

describe("production worker heartbeat wiring", () => {
  it("gates worker startup on the database even when Docker bypasses Compose ordering", () => {
    const entrypoint = source("infra/docker/entrypoint.sh");
    expect(entrypoint).toContain('node /app/scripts/lib/worker-database-startup.mjs');
    expect(entrypoint).toContain('[ -n "${WORKER_HEALTH_ID:-}" ]');
    const compose = source("compose.yaml");
    for (const [name] of WORKERS) {
      const block = compose.slice(compose.indexOf(`  ${name}:`)).split(/\n  [a-z][a-z0-9-]*:/)[0]!;
      expect(block).toMatch(/depends_on:\n      postgres:\n        condition: service_healthy/);
      expect(block).not.toMatch(/depends_on:[\s\S]*?\bmigrate:/);
    }
  });
  it.each(WORKERS)("advances %s health only from its processing loop", (worker, path) => {
    const workerSource = source(path);
    expect(workerSource).toContain("createWorkerHealthReporter");
    expect(workerSource).toContain(`worker: "${worker}"`);
    expect(workerSource).toMatch(/\.success\(\)/);
    expect(workerSource).toMatch(/\.retry\(error\)/);
    expect(workerSource).toMatch(/\.terminalFailure\(error\)/);
    expect(workerSource).not.toMatch(/setInterval\([^)]*\.success/);
  });

  it("ships the reporter and fail-closed checker in every worker-derived image", () => {
    const dockerfile = source("Dockerfile");
    const workerStart = dockerfile.indexOf("FROM final-base AS worker");
    const operationsStart = dockerfile.indexOf("FROM worker AS operations", workerStart);
    const workerStage = dockerfile.slice(workerStart, operationsStart);
    expect(workerStage).toContain("scripts/lib/worker-health.ts");
    expect(workerStage).toContain("scripts/lib/worker-health-check.mjs ./scripts/lib/worker-health-check.mjs");
    expect(workerStage).toContain("scripts/check-worker-health.mjs ./scripts/check-worker-health.mjs");
  });

  it("gives every long-running worker an identity-bound recent-heartbeat healthcheck", () => {
    const compose = source("compose.yaml");
    const serviceNames = WORKERS.map(([name]) => name);
    for (const [index, name] of serviceNames.entries()) {
      const block = composeService(compose, name, serviceNames[index + 1] ?? "lifecycle");
      expect(block).toContain(`WORKER_HEALTH_ID: ${name}`);
      expect(block).toMatch(/WORKER_HEALTH_MAX_AGE_SECONDS: "[1-9][0-9]*"/);
      expect(block).toContain('WORKER_HEALTH_MAX_FAILURES: "2"');
      expect(block).toContain("healthcheck:");
      expect(block).toContain('test: ["CMD", "node", "/app/scripts/check-worker-health.mjs"]');
    }
    // Loading TypeScript support for every check cost more than the check itself.
    expect(compose).not.toMatch(/test: .*tsx/);
  });

  it("runs the checker on plain Node with nothing beyond the standard library", () => {
    const imports = (path: string) =>
      [...source(path).matchAll(/from "([^"]+)"/g)].map((match) => match[1]!);
    expect(imports("scripts/check-worker-health.mjs")).toEqual(["./lib/worker-health-check.mjs"]);
    expect(imports("scripts/lib/worker-health-check.mjs").every((name) => name.startsWith("node:"))).toBe(true);

    const run = (env: Record<string, string>, ...args: string[]) => spawnSync(
      process.execPath,
      ["scripts/check-worker-health.mjs", ...args],
      { cwd: ROOT, encoding: "utf8", env: { NODE_ENV: "test", ...env } as NodeJS.ProcessEnv },
    );
    for (const result of [
      run({}),
      run({ WORKER_HEALTH_ID: "absent-worker", WORKER_HEALTH_MAX_AGE_SECONDS: "0", WORKER_HEALTH_MAX_FAILURES: "2" }),
      run({ WORKER_HEALTH_ID: "absent-worker", WORKER_HEALTH_MAX_AGE_SECONDS: "60", WORKER_HEALTH_MAX_FAILURES: "2" }),
    ]) {
      expect(result.status).toBe(1);
      expect(result.stderr.trim()).toBe("worker health check failed");
    }
  });
});
