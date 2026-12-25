import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ regrades: vi.fn(), repairs: vi.fn(), loop: vi.fn() }));

vi.mock("../src/lib/assessment-corrections/worker", () => ({ processAssessmentRegradeBatch: mocks.regrades }));
vi.mock("../src/lib/assessment-corrections/mastery-repair", () => ({
  processAssessmentMasteryProjectionRepairBatch: mocks.repairs,
}));
vi.mock("../src/lib/db/client", () => ({ pool: { end: vi.fn() } }));
vi.mock("../src/lib/worker-loop", () => ({ logWorkerBatch: vi.fn(), runWorkerLoop: mocks.loop }));
vi.mock("./lib/worker-health", () => ({ createWorkerHealthReporter: () => ({ success: vi.fn() }) }));

it("keeps the regrade worker busy while mastery repairs are waiting", async () => {
  mocks.regrades.mockResolvedValue({ processed: 0, succeeded: 0, failed: 0 });
  mocks.repairs
    .mockResolvedValueOnce({ processed: 20, applied: 20, unresolved: 0 })
    .mockResolvedValueOnce({ processed: 0, applied: 0, unresolved: 0 });
  await import("./process-assessment-regrades");
  await vi.waitFor(() => expect(mocks.loop).toHaveBeenCalledOnce());
  const { runBatch } = mocks.loop.mock.calls[0]![0] as { runBatch: () => Promise<{ processed: number }> };
  await expect(runBatch()).resolves.toEqual({ processed: 20 });
  await expect(runBatch()).resolves.toEqual({ processed: 0 });
});
