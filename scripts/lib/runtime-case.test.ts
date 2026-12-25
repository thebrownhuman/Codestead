import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { reportFailedCases, runRuntimeCase } from "./runtime-case";

const finished = { code: 0, stdout: "ok", stderr: "", timedOut: false };
const hung = { code: null, stdout: "", stderr: "", timedOut: true };
const notStarted = { code: 125, stdout: "", stderr: "daemon error", timedOut: false };

describe("runRuntimeCase", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["finished", finished],
    ["exited with an error", { ...finished, code: 1 }],
    ["was killed for memory", { ...finished, code: 137 }],
  ])("keeps the first result when the case %s", async (_name, result) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const run = vi.fn().mockResolvedValue(result);

    await expect(runRuntimeCase("c.loops", run)).resolves.toBe(result);
    expect(run).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["the container hung", hung, /c\.loops.*did not finish/],
    ["the program was never started", notStarted, /c\.loops.*could not be started/],
  ])("runs the case once more when %s, and says so", async (_name, result, message) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const run = vi.fn().mockResolvedValueOnce(result).mockResolvedValue(finished);

    await expect(runRuntimeCase("c.loops", run)).resolves.toBe(finished);
    expect(run).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(message));
  });

  it("does not try a third time", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const run = vi.fn().mockResolvedValue(hung);

    await expect(runRuntimeCase("c.loops", run)).resolves.toBe(hung);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("reportFailedCases", () => {
  afterEach(() => vi.restoreAllMocks());

  it("prints nothing when every case passed", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(reportFailedCases([{ itemId: "a", status: "passed" }])).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it("names each failed case with its reason and returns them", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failed = { itemId: "c.loops.code", testId: "hidden-2", status: "failed" as const, failure: "timeout" };
    const withoutTestId = { itemId: "dsa.sort.java", status: "failed" as const, failure: "runner exit 1" };

    expect(reportFailedCases([{ itemId: "a", status: "passed" }, failed, withoutTestId]))
      .toEqual([failed, withoutTestId]);
    const printed = error.mock.calls.flat().join("\n");
    expect(printed).toContain("2 of 3 cases failed");
    expect(printed).toContain("c.loops.code hidden-2: timeout");
    expect(printed).toContain("dsa.sort.java: runner exit 1");
  });

  it("keeps a long list and a long reason short", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    reportFailedCases(Array.from({ length: 30 }, (_, index) => ({
      itemId: `item-${index}`,
      status: "failed" as const,
      failure: "x".repeat(5_000),
    })));

    const printed = error.mock.calls.flat().join("\n");
    expect(printed).toContain("item-19");
    expect(printed).not.toContain("item-20");
    expect(printed).toContain("and 10 more");
    expect(printed.length).toBeLessThan(15_000);
  });
});

describe("the curriculum verifiers", () => {
  const source = (file: string) => readFileSync(path.join(process.cwd(), "scripts", file), "utf8");

  it.each([
    "verify-c-cpp-executable-tranche.ts",
    "verify-dsa-language-parity.ts",
    "verify-web-executable-tranche.ts",
    "pinned-curriculum-runtime.ts",
  ])("%s runs its containers through runRuntimeCase", (file) => {
    expect(source(file)).toMatch(/runRuntimeCase\(/);
  });

  it.each([
    "verify-c-cpp-executable-tranche.ts",
    "verify-dsa-language-parity.ts",
    "verify-web-executable-tranche.ts",
    "verify-java-python-code-tasks.ts",
    "verify-ai-code-tasks.ts",
  ])("%s names failed cases before it compares the evidence", (file) => {
    const value = source(file);
    expect(value.lastIndexOf("reportFailedCases(")).toBeGreaterThan(-1);
    expect(value.lastIndexOf("reportFailedCases(")).toBeLessThan(value.indexOf("await verifyOrApplyDeterministicEvidence("));
  });
});
