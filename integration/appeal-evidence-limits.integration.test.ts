import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { getAdminAppealDetail, listAdminAppeals } from "@/lib/appeals/admin-service";
import { hashAppealEvidence } from "@/lib/appeals/evidence";
import { db, pool } from "@/lib/db/client";
import { appeal, attempt, examEvent, examSession, project, projectReview, user } from "@/lib/db/schema";
import { BLUEPRINT_RESPONSE_KEY, RESULT_RESPONSE_KEY } from "@/lib/exams/constants";
import { resetDisposableIntegrationDatabase } from "./support/reset-disposable-database";

const LEARNER_ID = "appeal-evidence-learner";
const ATTEMPT_ID = "a3000000-0000-4000-8000-000000000001";
const SESSION_ID = "a3000000-0000-4000-8000-000000000002";
const APPEAL_ID = "a3000000-0000-4000-8000-000000000003";
const EVIDENCE = { schemaVersion: 1, targetType: "exam_attempt" };

beforeEach(async () => {
  await resetDisposableIntegrationDatabase(pool);
  await db.insert(user).values({
    id: LEARNER_ID,
    publicId: "a3000000-0000-4000-8000-0000000000aa",
    name: "Long Exam Learner",
    email: "long-exam@integration.invalid",
    role: "learner",
    status: "active",
  });
});

afterAll(async () => {
  await pool.end();
});

async function seedExamAppeal() {
  await db.insert(attempt).values({
    id: ATTEMPT_ID,
    userId: LEARNER_ID,
    kind: "exam",
    status: "graded",
    policyVersion: "policy-v1",
    contentVersion: "content-v1",
    score: 40,
    passed: false,
  });
  await db.insert(examSession).values({
    id: SESSION_ID,
    attemptId: ATTEMPT_ID,
    userId: LEARNER_ID,
    status: "graded",
    serverStartedAt: new Date("2026-07-12T08:00:00.000Z"),
    serverDeadlineAt: new Date("2026-07-12T09:00:00.000Z"),
  });
  await db.insert(appeal).values({
    id: APPEAL_ID,
    userId: LEARNER_ID,
    attemptId: ATTEMPT_ID,
    category: "scoring",
    reason: "The recorded score does not match my final answers.",
    evidence: EVIDENCE,
    evidenceHash: hashAppealEvidence(EVIDENCE),
  });
}

async function saveAnswers(itemKey: string, count: number, bytes: number, startsAt: string) {
  await pool.query(
    `insert into response (attempt_id, item_key, revision, answer, saved_at)
     select $1, $2, n, jsonb_build_object('text', $2 || ' save ' || n || repeat('x', $4)),
            $5::timestamptz + n * interval '1 second'
       from generate_series(1, $3) n`,
    [ATTEMPT_ID, itemKey, count, bytes, startsAt],
  );
}

async function storeForm() {
  await pool.query(
    `insert into response (attempt_id, item_key, revision, answer, source, saved_at)
     values ($1, $2, 1, $4, 'server', '2026-07-12T08:00:00Z'),
            ($1, $3, 1, $5, 'server', '2026-07-12T10:00:00Z')`,
    [
      ATTEMPT_ID,
      BLUEPRINT_RESPONSE_KEY,
      RESULT_RESPONSE_KEY,
      { snapshot: { schemaVersion: 1, formId: "form-1", seed: "hidden", items: [] } },
      { result: { officialScorePercent: 40 } },
    ],
  );
}

async function submitCode(type: string, count: number, bytes: number, startsAt: string) {
  await pool.query(
    `insert into code_submission
       (user_id, attempt_id, language, source_code, source_hash, submission_type, request_id,
        runtime_image_digest, status, created_at)
     select $1, $2, 'python', $3 || ' ' || n || repeat('x', $5), repeat('a', 64), $3, $3 || '-request-' || n,
            'sha256:test', 'succeeded', $6::timestamptz + n * interval '1 second'
       from generate_series(1, $4) n`,
    [LEARNER_ID, ATTEMPT_ID, type, count, bytes, startsAt],
  );
}

describe("appeal evidence for a long exam", () => {
  it("shows the stored result and the newest answer to every question", async () => {
    await seedExamAppeal();
    await saveAnswers("item-1", 700, 0, "2026-07-12T08:01:00Z");
    await saveAnswers("item-2", 30, 0, "2026-07-12T08:30:00Z");
    await saveAnswers("item-3", 1, 0, "2026-07-12T08:59:00Z");
    await storeForm();

    const detail = await getAdminAppealDetail(APPEAL_ID);

    expect(detail.publicForm).toMatchObject({ formId: "form-1" });
    expect(detail.originalResult).toMatchObject({ officialScorePercent: 40 });
    const newest = new Map(detail.answers.map((entry) => [entry.itemId, entry.revision]));
    expect(Object.fromEntries(newest)).toEqual({ "item-1": 700, "item-2": 30, "item-3": 1 });
    expect(detail.answers).toHaveLength(41);
    expect(detail.answers[0]).toMatchObject({ itemId: "item-1", revision: 681 });
    expect(detail.omittedAnswerSaves).toBe(690);
  });

  it("keeps large answers and sources to a size that the page can open", async () => {
    await seedExamAppeal();
    await storeForm();
    for (let item = 1; item <= 6; item += 1) {
      await saveAnswers(`item-${item}`, 12, 120_000, "2026-07-12T08:01:00Z");
    }
    await submitCode("exam_final_test", 2, 120_000, "2026-07-12T08:02:00Z");
    await submitCode("server_run", 90, 120_000, "2026-07-12T08:10:00Z");

    const detail = await getAdminAppealDetail(APPEAL_ID);

    expect(new Set(detail.answers.filter((entry) => entry.revision === 12).map((entry) => entry.itemId)).size).toBe(6);
    expect(detail.answers.length + detail.omittedAnswerSaves).toBe(72);
    expect(detail.omittedAnswerSaves).toBeGreaterThan(0);
    const sources = detail.codeSubmissions.map((entry) => entry.sourceCode.replace(/x+$/, ""));
    expect(sources.slice(0, 2)).toEqual(["exam_final_test 1", "exam_final_test 2"]);
    expect(sources.at(-1)).toBe("server_run 90");
    expect(detail.codeSubmissions.length + detail.omittedCodeSubmissions).toBe(92);
    expect(JSON.stringify(detail).length).toBeLessThan(9 * 1024 * 1024);
  });

  it("keeps every answer and source of an ordinary exam, oldest first", async () => {
    await seedExamAppeal();
    await storeForm();
    await saveAnswers("item-1", 3, 0, "2026-07-12T08:01:00Z");
    await submitCode("exam_final_test", 1, 0, "2026-07-12T08:50:00Z");
    await submitCode("server_run", 2, 0, "2026-07-12T08:10:00Z");

    const detail = await getAdminAppealDetail(APPEAL_ID);

    expect(detail.answers.map((entry) => entry.revision)).toEqual([1, 2, 3]);
    expect(detail.codeSubmissions.map((entry) => entry.sourceCode)).toEqual([
      "server_run 1", "server_run 2", "exam_final_test 1",
    ]);
    expect(detail).toMatchObject({ omittedAnswerSaves: 0, omittedCodeSubmissions: 0 });
  });

  it("keeps the newest exam events", async () => {
    await seedExamAppeal();
    await db.insert(examEvent).values(Array.from({ length: 1_005 }, (_, index) => ({
      examSessionId: SESSION_ID,
      clientEventId: `client-event-${index}`,
      type: `event-${index}`,
      occurredAt: new Date(Date.UTC(2026, 6, 12, 8, 0, index)),
    })));

    const { integrityEvents } = await getAdminAppealDetail(APPEAL_ID);

    expect(integrityEvents).toHaveLength(1_000);
    expect(integrityEvents[0]?.type).toBe("event-5");
    expect(integrityEvents.at(-1)?.type).toBe("event-1004");
  });
});

describe("admin history lists", () => {
  const day = (number: number) => new Date(Date.UTC(2026, 6, number));

  it("keeps new appeals inside the limit", async () => {
    await db.insert(project).values({ userId: LEARNER_ID, title: "Portfolio", summary: "Tested", id: SESSION_ID });
    const statuses = ["upheld", "upheld", "needs_learner_input", "open", "open"];
    for (const [index, status] of statuses.entries()) {
      const [review] = await db.insert(projectReview).values({
        projectId: SESSION_ID,
        commitSha: `commit-${index}`,
        analyzerVersion: "static-review-v1",
        findings: [],
        status: "complete",
      }).returning({ id: projectReview.id });
      await db.insert(appeal).values({
        userId: LEARNER_ID,
        projectReviewId: review!.id,
        category: "project_finding",
        reason: `appeal ${index}`,
        status,
        createdAt: day(index + 1),
      });
    }

    const reasons = async (input: Parameters<typeof listAdminAppeals>[0]) =>
      (await listAdminAppeals(input)).map((entry) => entry.reason);
    expect(await reasons({ scope: "all", limit: 2 })).toEqual(["appeal 4", "appeal 3"]);
    expect(await reasons({ scope: "all" })).toEqual([4, 3, 2, 1, 0].map((index) => `appeal ${index}`));
    expect(await reasons({ scope: "actionable" })).toEqual(["appeal 3", "appeal 4", "appeal 2"]);
  });
});
