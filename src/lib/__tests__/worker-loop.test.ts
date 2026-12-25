import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logWorkerBatch, runWorkerLoop } from "../worker-loop";

const POLL_MS = 5_000;

function harness(input: { once?: boolean; runBatch: () => Promise<{ processed: number }> }) {
  const signals = new EventEmitter();
  let settled = false;
  const loop = runWorkerLoop({ once: false, pollMs: POLL_MS, signals, ...input })
    .finally(() => { settled = true; });
  return { signals, loop, isSettled: () => settled };
}

describe("runWorkerLoop", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("polls after an idle batch and continues quickly after a busy one", async () => {
    const runBatch = vi.fn()
      .mockResolvedValueOnce({ processed: 1 })
      .mockResolvedValue({ processed: 0 });
    const { signals, loop } = harness({ runBatch });
    await vi.advanceTimersByTimeAsync(499);
    expect(runBatch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(runBatch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(runBatch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(runBatch).toHaveBeenCalledTimes(3);
    signals.emit("SIGTERM");
    await loop;
  });

  it.each(["SIGTERM", "SIGINT"])("wakes from the idle sleep on %s without another batch", async (signal) => {
    const runBatch = vi.fn().mockResolvedValue({ processed: 0 });
    const { signals, loop } = harness({ runBatch });
    await vi.advanceTimersByTimeAsync(10);
    signals.emit(signal);
    await loop;
    expect(runBatch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("finishes the running batch before it stops, and does not sleep afterwards", async () => {
    let finishBatch!: (report: { processed: number }) => void;
    const runBatch = vi.fn(() => new Promise<{ processed: number }>((done) => { finishBatch = done; }));
    const { signals, loop, isSettled } = harness({ runBatch });
    signals.emit("SIGTERM");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(isSettled()).toBe(false);
    finishBatch({ processed: 1 });
    await loop;
    expect(runBatch).toHaveBeenCalledTimes(1);
  });

  it("runs a single batch in once mode", async () => {
    const runBatch = vi.fn().mockResolvedValue({ processed: 1 });
    const { signals, loop } = harness({ once: true, runBatch });
    await loop;
    expect(runBatch).toHaveBeenCalledTimes(1);
    expect(signals.eventNames()).toEqual([]);
  });

  it("passes a batch failure on and removes its signal listeners", async () => {
    const failure = new Error("batch failed");
    const { signals, loop } = harness({ runBatch: () => Promise.reject(failure) });
    await expect(loop).rejects.toBe(failure);
    expect(signals.eventNames()).toEqual([]);
  });

  it("restores default signal handling once it has stopped", async () => {
    const { signals, loop } = harness({ runBatch: async () => ({ processed: 0 }) });
    await vi.advanceTimersByTimeAsync(10);
    signals.emit("SIGINT");
    await loop;
    expect(signals.eventNames()).toEqual([]);
  });
});

describe("logWorkerBatch", () => {
  function logged(run: () => void) {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      run();
      return info.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown);
    } finally {
      info.mockRestore();
    }
  }

  it("says nothing about a poll that found no work", () => {
    expect(logged(() => {
      logWorkerBatch("sample.batch", { processed: 0, failed: 0, reports: [], nested: { applied: 0 } });
      logWorkerBatch("sample.batch", { processed: 0 }, { details: { worker: "reward-1", durationMs: 12 } });
    })).toEqual([]);
  });

  it("reports any count, including one nested or one without a processed item", () => {
    expect(logged(() => {
      logWorkerBatch("sample.batch", { processed: 0, exhausted: 2 }, { details: { durationMs: 12 } });
      logWorkerBatch("sample.batch", { processed: 0, repairs: { applied: 1 } });
    })).toEqual([
      { event: "sample.batch", processed: 0, exhausted: 2, durationMs: 12 },
      { event: "sample.batch", processed: 0, repairs: { applied: 1 } },
    ]);
  });

  it("always reports a run an operator started by hand", () => {
    expect(logged(() => logWorkerBatch("sample.batch", { processed: 0 }, { always: true })))
      .toEqual([{ event: "sample.batch", processed: 0 }]);
  });

  it.each([
    "process-rewards",
    "process-exam-finalizations",
    "process-practice-runner-recoveries",
    "process-assessment-regrades",
    "process-project-review-corrections",
    "process-file-erasures",
    "scan-uploads",
    "process-outbox",
  ])("%s reports its batches through it", (name) => {
    const source = readFileSync(resolve(process.cwd(), `scripts/${name}.ts`), "utf8");
    expect(source).toMatch(/logWorkerBatch\(\s*"[a-z_.]+batch"/u);
    expect(source).toContain("always: once");
    expect(source).not.toMatch(/event: "[a-z_.]+batch"/u);
  });
});

describe("simple worker scripts", () => {
  it.each([
    "process-rewards",
    "process-exam-finalizations",
    "process-practice-runner-recoveries",
    "process-assessment-regrades",
    "process-project-review-corrections",
  ])("%s stops through the shared loop and then closes its pool", (name) => {
    const source = readFileSync(resolve(process.cwd(), `scripts/${name}.ts`), "utf8");
    expect(source).toContain("await runWorkerLoop({");
    expect(source).not.toContain("while (true)");
    expect(source).toContain(".finally(() => pool.end())");
  });
});
