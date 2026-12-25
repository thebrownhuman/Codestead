import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ admit: vi.fn(), begin: vi.fn(), settle: vi.fn(), record: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ db: {}, pool: {} }));
vi.mock("@/lib/runner/admission", async (original) => ({
  ...await original<typeof import("@/lib/runner/admission")>(),
  admitRunnerJob: mocks.admit, beginRunnerDispatch: mocks.begin,
  settleRunnerJob: mocks.settle, recordRunnerDispatch: mocks.record,
}));

import { executeExamCode } from "./service";
import type { RunnerRequest } from "@/lib/runner/client";
import { IMAGE, languages, outcomes, score, tests, transport, withNativeRunnerBaseline, verdict, version } from "../../../../../scripts/lib/provider-parity-fixtures";

const admission = { submissionId: "submission", runnerJobId: "job", userId: "learner",
  requestId: "request", requestHash: "a".repeat(64), submissionType: "exam_final_test", status: "queued",
  remoteJobId: null, result: null, runtimeImageDigest: "pending", queuedAt: new Date(), duplicate: false };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.admit.mockResolvedValue(admission);
  mocks.begin.mockResolvedValue({ replayed: false, remoteJobId: null });
  mocks.settle.mockResolvedValue({ replayed: false });
  mocks.record.mockResolvedValue({ replayed: false });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function input(provider: string, language: typeof languages[number]) {
  return { userId: "learner", attemptId: "attempt", sessionId: "session", itemId: "item", language,
    sourceCode: "source", mode: "TEST" as const,
    tests: tests.map((test) => ({ id: test.id, visibility: test.visibility, category: test.category,
      stdin: test.stdin, expectedStdout: test.expectedStdout, comparison: test.comparison })), testBundleVersion: "v1",
    expectedRuntimeVersion: version(provider, language), expectedRuntimeImageDigest: IMAGE,
    idempotencySeed: "same-finalization-generation", submissionType: "exam_final_test" };
}

describe("official exam provider parity", () => {
  for (const language of languages) {
    it.each(outcomes)(`${language} %s retains verdict, score and critical gates`, async (outcome) => {
      transport("legacy", outcome);
      const legacy = await withNativeRunnerBaseline(() => executeExamCode(input("legacy", language)));
      const fetch = transport("piston", outcome);
      const piston = await executeExamCode(input("piston", language));
      expect(verdict(piston)).toEqual(verdict(legacy));
      expect(score(piston, language)).toEqual(score(legacy, language));
      expect(score(piston, language).officialScorePercent).toBe(outcome === "accepted" ? 100 : outcome === "wrong_answer" ? 50 : 0);
      expect(piston.tests).toHaveLength(2);
      expect(piston.tests[1]).not.toHaveProperty("expectedStdout");
      expect(fetch.mock.calls.every(([url]) => String(url).startsWith("http://piston:"))).toBe(true);
      expect(mocks.admit).toHaveBeenLastCalledWith(expect.objectContaining({ submissionType: "exam_final_test" }));
    });
  }

  it("rejects unsupported legacy attempts explicitly before admission or HTTP", async () => {
    const fetch = transport("piston", "accepted");
    await expect(executeExamCode(input("legacy", "c"))).rejects.toMatchObject({ code: "RUNNER_RUNTIME_RETIRED" });
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.admit).not.toHaveBeenCalled();
  });

  it.each(["legacy", "piston"])("%s cannot grade a missing runtime pin", async (provider) => {
    const fetch = transport(provider, "accepted");
    await expect(executeExamCode({ ...input(provider, "c"), expectedRuntimeImageDigest: undefined }))
      .rejects.toMatchObject({ code: "RUNNER_RUNTIME_PIN_MISSING" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["piston"])("%s still rejects evidence for a different image digest", async (provider) => {
    transport(provider, "accepted");
    await expect(executeExamCode({ ...input(provider, "c"), expectedRuntimeImageDigest: `sha256:${"f".repeat(64)}` }))
      .rejects.toMatchObject({ code: "RUNNER_RUNTIME_MISMATCH" });
    expect(mocks.settle).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", runtimeImageDigest: "runner-runtime-mismatch" }));
  });

  it("rejects legacy configuration rather than switching a Piston attempt to native", async () => {
    const fetch = transport("legacy", "accepted");
    await expect(executeExamCode(input("piston", "python"))).rejects.toMatchObject({ code: "RUNNER_UNAVAILABLE" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not resume a persisted native remote job on Piston", async () => {
    mocks.begin.mockResolvedValue({ replayed: false, remoteJobId: "legacy-job" });
    const fetch = transport("piston", "accepted");
    await expect(executeExamCode(input("legacy", "python"))).rejects.toMatchObject({ code: "RUNNER_RUNTIME_RETIRED" });
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.begin).not.toHaveBeenCalled();
  });

  it.each(languages)("%s: an answer that does not compile is graded 0, not sent to review", async (language) => {
    transport("legacy", "compile_error");
    const legacy = await withNativeRunnerBaseline(() => executeExamCode(input("legacy", language)));
    transport("piston", "compile_error");
    const piston = await executeExamCode(input("piston", language));

    expect(piston).toMatchObject({ status: "COMPILE_ERROR", tests: [], totals: { passed: 0, failed: 0, total: 0 } });
    expect(verdict(piston)).toEqual(verdict(legacy));
    expect(mocks.settle).toHaveBeenLastCalledWith(expect.objectContaining({ status: "succeeded" }));
    expect(score(piston, language)).toEqual(score(legacy, language));
    expect(score(piston, language)).toMatchObject({
      gradingStatus: "graded", outcome: "NOT_PASSED", officialScorePercent: 0, earnedPoints: 0,
      pendingReviewItemIds: [], compilationGatePassed: false, infrastructureFailure: false,
    });
  });

  it("grades a stored compile failure 0 when finalization replays it", async () => {
    transport("piston", "compile_error");
    const first = await executeExamCode(input("piston", "c"));
    mocks.admit.mockResolvedValue({ ...admission, status: "succeeded", duplicate: true, result: JSON.parse(JSON.stringify(first)) });
    const fetch = transport("piston", "accepted");
    await expect(executeExamCode(input("piston", "c"))).resolves.toEqual(first);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("still refuses a stored result that skipped the tests without a compile failure", async () => {
    transport("piston", "compile_error");
    const first = await executeExamCode(input("piston", "c"));
    mocks.admit.mockResolvedValue({ ...admission, status: "succeeded", duplicate: true,
      result: { ...first, status: "WRONG_ANSWER", compile: { ...first.compile, status: "OK", exitCode: 0 } } });
    await expect(executeExamCode(input("piston", "c"))).rejects.toMatchObject({ code: "RUNNER_TEST_MANIFEST_MISMATCH" });
  });

  it.each(["unknown", "piston"])("%s configuration failure never falls back", async (provider) => {
    const fetch = transport(provider, "accepted");
    vi.stubEnv(provider === "piston" ? "PISTON_URL" : "RUNNER_BASE_URL", "");
    await expect(executeExamCode(input(provider, "c"))).rejects.toMatchObject({ code: provider === "unknown" ? "RUNNER_RUNTIME_RETIRED" : "RUNNER_UNAVAILABLE" });
    expect(fetch).not.toHaveBeenCalled();
  });
});
