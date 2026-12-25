import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

vi.mock("@sentry/nextjs", () => ({
  dedupeIntegration: vi.fn(),
  globalHandlersIntegration: vi.fn(),
  init: vi.fn(),
  linkedErrorsIntegration: vi.fn(),
  replayIntegration: vi.fn(),
}));

it("offers the browser only the monitoring parts it uses", async () => {
  const sdk = await import("@/lib/observability/browser-monitoring-sdk");
  expect(Object.keys(sdk).sort()).toEqual([
    "dedupeIntegration", "globalHandlersIntegration", "init", "linkedErrorsIntegration",
  ]);
});

it("does not download the whole package from the browser start-up file", () => {
  const source = readFileSync("src/instrumentation-client.ts", "utf8");
  expect(source).toContain('import("@/lib/observability/browser-monitoring-sdk")');
  expect(source).not.toContain('import("@sentry/nextjs")');
});
