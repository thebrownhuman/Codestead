import { describe, expect, it } from "vitest";

import type {
  ExamFormSnapshot,
  ExamItem,
  ExamResult,
  ExamRunnerResult,
} from "./contracts";
import type { StoredEvidence } from "@/lib/learning-service/types";
import { buildTargetedMasteryRecheckForm, verifyEquivalentFormParity } from "./blueprint";
import {
  canConsumeEquivalentReexamGrant,
  computeRetakeEligibility,
  deduplicateExamEvents,
  disconnectedDeltaSeconds,
  evaluateStartDevice,
  examEventCapReached,
  MAX_EXAM_EVENTS_PER_SESSION,
  gradeExamSubmission,
  hasDeadlinePassed,
  hasPersistedRemediationEvidence,
  latestRevisionByItem,
  sanitizeEventMetadata,
} from "./policy";
import { remainingExamSeconds, serverClockOffsetMs } from "@/lib/exams/received-at";

function runnerItem(id: string, points: number, testId = `${id}-test`): ExamItem {
  return {
    id,
    skillId: `skill-${id}`,
    clusterId: `cluster-${id}`,
    title: id,
    prompt: id,
    kind: "code",
    points,
    critical: false,
    language: "python",
    starterCode: "",
    gradingEvidence: {
      kind: "runner-tests",
      bundleVersion: "bundle-1",
      tests: [{
        id: testId,
        visibility: "HIDDEN",
        category: "core",
        stdin: "",
        expectedStdout: "ok",
        comparison: "TRIMMED",
        critical: false,
      }],
    },
  };
}

function deterministicEvidence(
  skillId: string,
  recordedAt: string,
  overrides: Partial<StoredEvidence> & {
    readonly envelope?: Readonly<Record<string, unknown>>;
  } = {},
): StoredEvidence {
  const {
    envelope: envelopeOverrides = {},
    ...rowOverrides
  } = overrides;
  return {
    id: `evidence-${skillId}-${recordedAt}`,
    skillId,
    enrollmentId: "enrollment-1",
    conceptId: `concept-${skillId}`,
    languageContext: "conceptual",
    sourceType: "deterministic_attempt",
    sourceId: `source-${skillId}-${recordedAt}`,
    evidenceType: JSON.stringify({
      version: 1,
      origin: "deterministic_spec",
      skillId,
      itemVariantId: `variant-${skillId}`,
      evidenceLevel: "E3",
      assistanceLevel: "A0",
      correct: true,
      learningOpportunity: true,
      solutionRevealed: false,
      misconceptionTags: [],
      languageContext: "conceptual",
      ...envelopeOverrides,
    }),
    score: 1,
    weight: 1,
    criticalCriterion: "core",
    validity: "valid",
    recordedBy: "adaptive-deterministic-engine",
    recordedAt: new Date(recordedAt),
    ...rowOverrides,
  };
}

function failedResult(targets: readonly string[]): ExamResult {
  return {
    schemaVersion: 1,
    gradingStatus: "graded",
    outcome: "NOT_PASSED",
    officialScorePercent: 40,
    earnedPoints: 40,
    possiblePoints: 100,
    pendingReviewItemIds: [],
    failedCriticalClusters: [],
    masteryBlockingCodingItems: [],
    compilationGatePassed: false,
    infrastructureFailure: false,
    finalizedAt: "2026-07-12T00:10:00.000Z",
    finalizedBy: "learner-submit",
    policyVersion: "formal-exam-v1",
    remediation: { required: true, targets },
  };
}

function form(items: readonly ExamItem[]): ExamFormSnapshot {
  return {
    schemaVersion: 1,
    formId: "form-1",
    seed: "seed-1",
    courseId: "python",
    courseTitle: "Python",
    moduleId: "python.basics",
    moduleTitle: "Basics",
    contentVersion: "catalog-1:course-1",
    policyVersion: "formal-exam-v1",
    durationMinutes: 10,
    generatedAt: "2026-07-12T00:00:00.000Z",
    instructions: [],
    integrityDisclosure: {
      version: "v1",
      summary: "events disclosed",
      capturedEvents: [],
      notCaptured: [],
    },
    items,
  };
}

function exactItem(id: string, acceptedAnswer: string, points: number): ExamItem {
  return {
    id,
    skillId: `skill-${id}`,
    clusterId: `cluster-${id}`,
    title: id,
    prompt: id,
    kind: "short-answer",
    points,
    critical: false,
    gradingEvidence: {
      kind: "exact-answer",
      acceptedAnswers: [acceptedAnswer],
      caseSensitive: false,
    },
  };
}

function codeItem(): ExamItem {
  return {
    id: "code-1",
    skillId: "skill-code",
    clusterId: "cluster-code",
    title: "Code",
    prompt: "Code",
    kind: "code",
    points: 100,
    critical: true,
    language: "python",
    starterCode: "",
    gradingEvidence: {
      kind: "runner-tests",
      bundleVersion: "bundle-1",
      tests: [{
        id: "critical-1",
        visibility: "HIDDEN",
        category: "critical",
        stdin: "",
        expectedStdout: "ok",
        comparison: "TRIMMED",
        critical: true,
      }],
    },
  };
}

function runnerResult(overrides: Partial<ExamRunnerResult> = {}): ExamRunnerResult {
  return {
    status: "ACCEPTED",
    requestHash: "a".repeat(64),
    sourceHash: "b".repeat(64),
    runtimeVersion: "Python 3.14",
    imageDigest: `sha256:${"c".repeat(64)}`,
    compile: {
      status: "OK",
      exitCode: 0,
      stdout: "",
      stderr: "",
      wallTimeMs: 2,
    },
    tests: [{
      id: "critical-1",
      visibility: "HIDDEN",
      category: "critical",
      status: "PASSED",
      feedbackCode: "PASS",
      exitCode: 0,
      wallTimeMs: 2,
    }],
    totals: { passed: 1, failed: 0, total: 1 },
    startedAt: "2026-07-12T00:00:00.000Z",
    finishedAt: "2026-07-12T00:00:01.000Z",
    ...overrides,
  };
}

describe("server-authoritative exam timing", () => {
  it("uses the server clock offset instead of trusting the client clock", () => {
    const clientReceivedAt = Date.parse("2026-07-12T10:00:00.000Z");
    const offset = serverClockOffsetMs("2026-07-12T10:02:00.000Z", clientReceivedAt);
    expect(offset).toBe(120_000);
    expect(remainingExamSeconds("2026-07-12T10:07:00.000Z", clientReceivedAt, offset)).toBe(300);
  });

  it("expires at zero and selects the latest autosave revision", () => {
    const now = new Date("2026-07-12T10:07:00.000Z");
    expect(hasDeadlinePassed(new Date("2026-07-12T10:07:00.000Z"), now)).toBe(true);
    expect(remainingExamSeconds(now.toISOString(), now.getTime(), 0)).toBe(0);
    const latest = latestRevisionByItem([
      { itemKey: "q1", revision: 1, value: "old", savedAt: new Date("2026-07-12T10:01:00Z") },
      { itemKey: "q1", revision: 3, value: "latest", savedAt: new Date("2026-07-12T10:03:00Z") },
      { itemKey: "q1", revision: 2, value: "middle", savedAt: new Date("2026-07-12T10:02:00Z") },
    ]);
    expect(latest.get("q1")?.value).toBe("latest");
  });

  it("counts only the heartbeat gap beyond the expected reconnect interval", () => {
    expect(disconnectedDeltaSeconds(
      new Date("2026-07-12T10:00:00.000Z"),
      new Date("2026-07-12T10:00:45.000Z"),
      15,
    )).toBe(30);
    expect(disconnectedDeltaSeconds(
      new Date("2026-07-12T10:00:00.000Z"),
      new Date("2026-07-12T10:00:10.000Z"),
      15,
    )).toBe(0);
  });
});

describe("integrity event policy", () => {
  it("deduplicates focus events by client id", () => {
    const focus = { clientEventId: "event-focus-00000001", type: "window_focus" as const, metadata: { target: "window" } };
    expect(deduplicateExamEvents([focus, focus, { ...focus, clientEventId: "event-focus-00000002" }])).toHaveLength(2);
  });

  it("keeps focus metadata but drops clipboard contents and unknown fields", () => {
    expect(sanitizeEventMetadata({
      target: "window",
      pastedCharacters: 42,
      clipboardContents: "secret answer",
      arbitrary: { nested: true },
    })).toEqual({ target: "window", pastedCharacters: 42 });
  });
});

describe("exam device gate", () => {
  it("denies a phone even when its reported CSS width is large", () => {
    expect(evaluateStartDevice({
      viewportWidth: 932,
      viewportHeight: 430,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
    })).toEqual({ allowed: false, reason: "phone-detected" });
  });

  it("allows desktop and tablet-sized clients", () => {
    expect(evaluateStartDevice({ viewportWidth: 1366, viewportHeight: 768, userAgent: "Mozilla/5.0 Windows" }).allowed).toBe(true);
    expect(evaluateStartDevice({ viewportWidth: 820, viewportHeight: 1180, userAgent: "Mozilla/5.0 (iPad)" }).allowed).toBe(true);
  });
});

describe("evidence-safe grading", () => {
  it("makes a compiler error a deterministic functional failure", () => {
    const result = gradeExamSubmission({
      form: form([codeItem()]),
      answers: { "code-1": { sourceCode: "not valid", language: "python" } },
      runnerResults: {
        "code-1": runnerResult({
          status: "COMPILE_ERROR",
          compile: {
            status: "COMPILE_ERROR",
            exitCode: 1,
            stdout: "",
            stderr: "SyntaxError",
            wallTimeMs: 2,
          },
          tests: [],
          totals: { passed: 0, failed: 0, total: 0 },
        }),
      },
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "learner-submit",
    });
    expect(result.outcome).toBe("NOT_PASSED");
    expect(result.officialScorePercent).toBe(0);
    expect(result.compilationGatePassed).toBe(false);
  });

  it("awards pass at 80 percent without incorrectly awarding mastery", () => {
    const result = gradeExamSubmission({
      form: form([exactItem("q1", "yes", 80), exactItem("q2", "yes", 20)]),
      answers: { q1: { text: "yes" }, q2: { text: "no" } },
      runnerResults: {},
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "learner-submit",
    });
    expect(result.outcome).toBe("PASSED");
    expect(result.officialScorePercent).toBe(80);
    expect(result.masteryRecheck).toEqual({
      required: true,
      clusterIds: ["cluster-q2"],
      codingItemIds: [],
    });
  });

  it("awards mastery when all critical runner tests pass", () => {
    const result = gradeExamSubmission({
      form: form([codeItem()]),
      answers: { "code-1": { sourceCode: "print('ok')", language: "python" } },
      runnerResults: { "code-1": runnerResult() },
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "learner-submit",
    });
    expect(result.outcome).toBe("MASTERED");
    expect(result.officialScorePercent).toBe(100);
    expect(result.masteryBlockingCodingItems).toEqual([]);
  });

  it("never invents an official score when an item lacks answer or test evidence", () => {
    const pendingItem: ExamItem = {
      ...exactItem("q1", "yes", 100),
      gradingEvidence: { kind: "pending-review", reason: "No reviewed oracle." },
    };
    const result = gradeExamSubmission({
      form: form([pendingItem]),
      answers: { q1: { text: "yes" } },
      runnerResults: {},
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "deadline",
    });
    expect(result.outcome).toBe("PENDING_REVIEW");
    expect(result.officialScorePercent).toBeNull();
    expect(result.earnedPoints).toBeNull();
  });
});

describe("equivalent retake and targeted mastery recheck forms", () => {
  const source = form([exactItem("q1", "yes", 80), exactItem("q2", "yes", 20)]);
  const candidate: ExamFormSnapshot = {
    ...source,
    formId: "form-2",
    seed: "seed-2",
    generatedAt: "2026-07-13T00:00:00.000Z",
    items: source.items.map((item, index) => ({ ...item, id: `fresh-${index + 1}` })),
  };

  it("requires fresh identifiers while proving version and calibrated blueprint parity", () => {
    expect(verifyEquivalentFormParity(source, candidate)).toMatchObject({ equivalent: true, issues: [] });
    expect(verifyEquivalentFormParity(source, { ...candidate, contentVersion: "changed" })).toMatchObject({
      equivalent: false,
      issues: expect.arrayContaining(["CONTENT_VERSION_MISMATCH"]),
    });
    expect(verifyEquivalentFormParity(source, { ...candidate, seed: source.seed })).toMatchObject({
      equivalent: false,
      issues: expect.arrayContaining(["SEED_REUSED"]),
    });
  });

  it("builds a strictly shorter reviewed form from unmet targets and preserves the source pass", () => {
    const sourceResult: ExamResult = {
      ...failedResult([]),
      outcome: "PASSED",
      officialScorePercent: 80,
      earnedPoints: 80,
      compilationGatePassed: true,
      remediation: { required: false, targets: [] },
      masteryRecheck: { required: true, clusterIds: ["cluster-q2"], codingItemIds: [] },
    };
    const recheck = buildTargetedMasteryRecheckForm({
      sourceForm: source,
      sourceResult,
      candidateForm: candidate,
      now: new Date("2026-07-13T00:00:00.000Z"),
      formId: "recheck-form",
    });
    expect(recheck.purpose).toBe("mastery-recheck");
    expect(recheck.items).toHaveLength(1);
    expect(recheck.items[0]?.skillId).toBe("skill-q2");
    expect(recheck.items.length).toBeLessThan(source.items.length);
    expect(recheck.instructions[1]).toMatch(/prior passing result cannot be lowered/i);
  });

  it("fails closed on pending evidence and a target set that would not be shorter", () => {
    const baseResult: ExamResult = {
      ...failedResult([]), outcome: "PASSED", officialScorePercent: 90, earnedPoints: 90,
      compilationGatePassed: true, remediation: { required: false, targets: [] },
      masteryRecheck: { required: true, clusterIds: ["cluster-q1", "cluster-q2"], codingItemIds: [] },
    };
    expect(() => buildTargetedMasteryRecheckForm({
      sourceForm: source, sourceResult: baseResult, candidateForm: candidate,
    })).toThrow(/remain shorter/i);
    const unreviewed = {
      ...candidate,
      items: candidate.items.map((item, index) => index === 1
        ? { ...item, gradingEvidence: { kind: "pending-review" as const, reason: "not reviewed" } }
        : item),
    };
    expect(verifyEquivalentFormParity(source, unreviewed).issues).toContain("UNREVIEWED_EVIDENCE");
  });
});

describe("server-verified retake remediation", () => {
  const secondItem: ExamItem = {
    ...exactItem("q2", "yes", 50),
    skillId: "skill-second",
    clusterId: "shared-cluster",
  };
  const firstItem: ExamItem = {
    ...exactItem("q1", "yes", 50),
    skillId: "skill-first",
    clusterId: "shared-cluster",
  };
  const examForm = form([firstItem, secondItem]);

  it("denies a forged client completion claim when no persisted evidence exists", () => {
    const forgedInput = {
      result: failedResult(["shared-cluster"]),
      form: examForm,
      evidenceRows: [],
      remediationComplete: true,
    };
    expect(hasPersistedRemediationEvidence(forgedInput)).toBe(false);
  });

  it("denies stale evidence and requires every skill represented by a failed cluster", () => {
    const result = failedResult(["shared-cluster"]);
    expect(hasPersistedRemediationEvidence({
      result,
      form: examForm,
      evidenceRows: [
        deterministicEvidence("skill-first", "2026-07-12T00:09:59.000Z"),
        deterministicEvidence("skill-second", "2026-07-12T00:11:00.000Z"),
      ],
    })).toBe(false);
    expect(hasPersistedRemediationEvidence({
      result,
      form: examForm,
      evidenceRows: [deterministicEvidence("skill-first", "2026-07-12T00:11:00.000Z")],
    })).toBe(false);
  });

  it("allows complete clean deterministic evidence recorded after the failure", () => {
    expect(hasPersistedRemediationEvidence({
      result: failedResult(["shared-cluster"]),
      form: examForm,
      evidenceRows: [
        deterministicEvidence("skill-first", "2026-07-12T00:11:00.000Z"),
        deterministicEvidence("skill-second", "2026-07-12T00:12:00.000Z", {
          envelope: { origin: "verified_runner", evidenceLevel: "E4" },
          sourceType: "verified_runner",
          recordedBy: "verified-runner",
        }),
      ],
    })).toBe(true);
  });

  it("rejects assisted, revealed, non-deterministic, and unresolved evidence", () => {
    const result = failedResult(["skill-first"]);
    for (const evidence of [
      deterministicEvidence("skill-first", "2026-07-12T00:11:00.000Z", {
        envelope: { assistanceLevel: "A1" },
      }),
      deterministicEvidence("skill-first", "2026-07-12T00:11:00.000Z", {
        envelope: { solutionRevealed: true },
      }),
      deterministicEvidence("skill-first", "2026-07-12T00:11:00.000Z", {
        sourceType: "llm_tutor",
        recordedBy: "model",
      }),
    ]) {
      expect(hasPersistedRemediationEvidence({ result, form: examForm, evidenceRows: [evidence] })).toBe(false);
    }
    expect(hasPersistedRemediationEvidence({
      result: failedResult(["missing-target"]),
      form: examForm,
      evidenceRows: [
        deterministicEvidence("skill-first", "2026-07-12T00:11:00.000Z"),
        deterministicEvidence("skill-second", "2026-07-12T00:11:00.000Z"),
      ],
    })).toBe(false);
  });

  it("still enforces the duration-based cooldown after remediation completes", () => {
    const result = failedResult(["skill-first"]);
    const beforeCooldown = computeRetakeEligibility({
      result,
      durationMinutes: 10,
      remediationComplete: true,
      nowMs: Date.parse("2026-07-12T01:09:59.999Z"),
    });
    expect(beforeCooldown).toMatchObject({ eligible: false, reason: "cooldown" });
    expect(computeRetakeEligibility({
      result,
      durationMinutes: 10,
      remediationComplete: true,
      nowMs: Date.parse("2026-07-12T01:10:00.000Z"),
    })).toMatchObject({ eligible: true, reason: "eligible" });
  });
});

describe("exam device gate rejects malformed or undersized claims", () => {
  it("rejects a non-finite or non-positive viewport claim", () => {
    expect(evaluateStartDevice({ viewportWidth: Number.NaN, viewportHeight: 800, userAgent: "Mozilla/5.0" }))
      .toEqual({ allowed: false, reason: "invalid-claim" });
    expect(evaluateStartDevice({ viewportWidth: 1024, viewportHeight: 0, userAgent: "Mozilla/5.0" }))
      .toEqual({ allowed: false, reason: "invalid-claim" });
    expect(evaluateStartDevice({ viewportWidth: 1024, viewportHeight: 800, userAgent: "x".repeat(1_001) }))
      .toEqual({ allowed: false, reason: "invalid-claim" });
  });

  it("rejects a viewport narrower than the minimum exam width", () => {
    expect(evaluateStartDevice({ viewportWidth: 600, viewportHeight: 800, userAgent: "Mozilla/5.0" }))
      .toEqual({ allowed: false, reason: "viewport-too-small" });
  });
});

describe("gradeExamSubmission pending and partial-credit branches", () => {
  it("leaves an exact-answer item pending when it has no accepted answers configured", () => {
    const brokenItem = { ...exactItem("q1", "yes", 100), gradingEvidence: { kind: "exact-answer" as const, acceptedAnswers: [], caseSensitive: false } };
    const result = gradeExamSubmission({
      form: form([brokenItem]),
      answers: { q1: { text: "yes" } },
      runnerResults: {},
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "learner-submit",
    });
    expect(result.gradingStatus).toBe("pending-review");
    expect(result.pendingReviewItemIds).toEqual(["q1"]);
  });

  it("grades an unordered multi-option answer regardless of the order the options are given", () => {
    const multi: ExamItem = {
      ...exactItem("q1", "a,b", 100),
      gradingEvidence: {
        kind: "exact-answer",
        acceptedAnswers: ["a,b", "First option,Second option"],
        caseSensitive: false,
        unordered: true,
      },
    };
    const grade = (text: string) => gradeExamSubmission({
      form: form([multi]),
      answers: { q1: { text } },
      runnerResults: {},
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "learner-submit",
    }).officialScorePercent;

    expect(grade("a,b")).toBe(100);
    expect(grade("b,a")).toBe(100);
    expect(grade("B, a")).toBe(100);
    expect(grade("second option, first option")).toBe(100);
    expect(grade("a")).toBe(0);
    expect(grade("a,b,c")).toBe(0);
    expect(grade("a,a,b")).toBe(0);
  });

  it("keeps ordinary exact answers order-sensitive", () => {
    const grade = (text: string) => gradeExamSubmission({
      form: form([exactItem("q1", "1,2", 100)]),
      answers: { q1: { text } },
      runnerResults: {},
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "learner-submit",
    }).officialScorePercent;

    expect(grade("1,2")).toBe(100);
    expect(grade("2,1")).toBe(0);
  });

  it("scores empty submitted source code as zero without invoking the runner", () => {
    const result = gradeExamSubmission({
      form: form([codeItem()]),
      answers: { "code-1": { sourceCode: "   ", language: "python" } },
      runnerResults: {},
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "learner-submit",
    });
    expect(result.outcome).toBe("NOT_PASSED");
    expect(result.officialScorePercent).toBe(0);
  });

  it("marks an item pending and flags infrastructure failure when the runner result is missing", () => {
    const result = gradeExamSubmission({
      form: form([codeItem()]),
      answers: { "code-1": { sourceCode: "print('ok')", language: "python" } },
      runnerResults: {},
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "learner-submit",
    });
    expect(result.gradingStatus).toBe("pending-review");
    expect(result.infrastructureFailure).toBe(true);
  });

  it("marks an item pending on an INFRASTRUCTURE_ERROR runner status", () => {
    const result = gradeExamSubmission({
      form: form([codeItem()]),
      answers: { "code-1": { sourceCode: "print('ok')", language: "python" } },
      runnerResults: {
        "code-1": runnerResult({ status: "INFRASTRUCTURE_ERROR" }),
      },
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "learner-submit",
    });
    expect(result.gradingStatus).toBe("pending-review");
    expect(result.infrastructureFailure).toBe(true);
  });

  it("marks an item pending when the runner result is missing a test the evidence expects", () => {
    const result = gradeExamSubmission({
      form: form([codeItem()]),
      answers: { "code-1": { sourceCode: "print('ok')", language: "python" } },
      runnerResults: {
        "code-1": runnerResult({ tests: [] }),
      },
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "learner-submit",
    });
    expect(result.gradingStatus).toBe("pending-review");
    expect(result.infrastructureFailure).toBe(true);
  });

  it("awards partial functional credit when only some non-critical tests pass", () => {
    const item = runnerItem("q1", 100);
    const result = gradeExamSubmission({
      form: form([item]),
      answers: { q1: { sourceCode: "print('nope')", language: "python" } },
      runnerResults: {
        q1: runnerResult({
          tests: [{
            id: "q1-test",
            visibility: "HIDDEN",
            category: "core",
            status: "FAILED",
            feedbackCode: "FAIL",
            exitCode: 1,
            wallTimeMs: 2,
          }],
          totals: { passed: 0, failed: 1, total: 1 },
        }),
      },
      finalizedAt: "2026-07-12T00:10:00.000Z",
      finalizedBy: "learner-submit",
    });
    expect(result.gradingStatus).toBe("graded");
    expect(result.officialScorePercent).toBe(0);
  });
});

describe("hasPersistedRemediationEvidence guard clauses", () => {
  const examForm = form([exactItem("q1", "yes", 100)]);

  it("trusts a client with no immutable form on file", () => {
    expect(hasPersistedRemediationEvidence({
      result: { ...failedResult(["cluster-q1"]) },
      form: null,
      evidenceRows: [],
    })).toBe(true);
  });

  it("fails closed on an unparsable finalization timestamp", () => {
    expect(hasPersistedRemediationEvidence({
      result: { ...failedResult(["cluster-q1"]), finalizedAt: "not-a-date" },
      form: examForm,
      evidenceRows: [],
    })).toBe(false);
  });

  it("re-establishes every skill on the form when no specific targets were identified", () => {
    const result = failedResult([]);
    expect(hasPersistedRemediationEvidence({
      result,
      form: examForm,
      evidenceRows: [deterministicEvidence("skill-q1", "2026-07-12T00:11:00.000Z")],
    })).toBe(true);
  });
});

describe("computeRetakeEligibility outcome and cooldown branches", () => {
  it("allows an immediate retake after an infrastructure failure", () => {
    expect(computeRetakeEligibility({
      result: { ...failedResult([]), infrastructureFailure: true },
      durationMinutes: 10,
      nowMs: Date.parse("2026-07-12T00:11:00.000Z"),
      remediationComplete: false,
    })).toMatchObject({ eligible: true, reason: "technical-incident" });
  });

  it("blocks a retake while grading is pending review", () => {
    expect(computeRetakeEligibility({
      result: { ...failedResult([]), gradingStatus: "pending-review", outcome: "PENDING_REVIEW" },
      durationMinutes: 10,
      nowMs: Date.parse("2026-07-12T00:11:00.000Z"),
      remediationComplete: false,
    })).toMatchObject({ eligible: false, reason: "pending-review" });
  });

  it("blocks a retake once mastery has already been awarded", () => {
    expect(computeRetakeEligibility({
      result: { ...failedResult([]), outcome: "MASTERED" },
      durationMinutes: 10,
      nowMs: Date.parse("2026-07-12T00:11:00.000Z"),
      remediationComplete: false,
    })).toMatchObject({ eligible: false, reason: "already-mastered" });
  });

  it("blocks a retake that failed and still needs remediation", () => {
    expect(computeRetakeEligibility({
      result: failedResult(["cluster-q1"]),
      durationMinutes: 10,
      nowMs: Date.parse("2026-07-12T00:11:00.000Z"),
      remediationComplete: false,
    })).toMatchObject({ eligible: false, reason: "remediation-required", requiresRemediation: true });
  });

  it("allows an eligible retake with no further cooldown pending", () => {
    expect(computeRetakeEligibility({
      result: failedResult([]),
      durationMinutes: 10,
      nowMs: Date.parse("2026-07-13T00:00:00.000Z"),
      remediationComplete: true,
    })).toMatchObject({ eligible: true, reason: "eligible", requiresRemediation: true });
  });
});

describe("authoritative equivalent re-exam grants", () => {
  it("binds consumption to the current failed source and blocks passed, mastered, pending, and stale sources", () => {
    const failed = failedResult([]);
    const input = {
      result: failed,
      grantSourceExamSessionId: "source-current",
      authoritativeExamSessionId: "source-current",
    };
    expect(canConsumeEquivalentReexamGrant(input)).toBe(true);
    expect(canConsumeEquivalentReexamGrant({ ...input, authoritativeExamSessionId: "source-newer" })).toBe(false);
    for (const outcome of ["PASSED", "MASTERED", "PENDING_REVIEW"] as const) {
      expect(canConsumeEquivalentReexamGrant({
        ...input,
        result: {
          ...failed,
          outcome,
          gradingStatus: outcome === "PENDING_REVIEW" ? "pending-review" : "graded",
        },
      })).toBe(false);
    }
    expect(canConsumeEquivalentReexamGrant({
      ...input,
      result: { ...failed, infrastructureFailure: true },
    })).toBe(false);
  });
});

describe("exam event cap", () => {
  it("admits events below the per-session cap and refuses at the cap", () => {
    expect(MAX_EXAM_EVENTS_PER_SESSION).toBeGreaterThan(0);
    expect(examEventCapReached(0)).toBe(false);
    expect(examEventCapReached(MAX_EXAM_EVENTS_PER_SESSION - 1)).toBe(false);
    expect(examEventCapReached(MAX_EXAM_EVENTS_PER_SESSION)).toBe(true);
    expect(examEventCapReached(MAX_EXAM_EVENTS_PER_SESSION + 50)).toBe(true);
  });
});
