import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { findActiveExam } from "@/app/api/exams/_lib/active-exam";
import { db, pool } from "@/lib/db/client";
import { attempt, examSession, response, user } from "@/lib/db/schema";
import { gateClosedBookCapability } from "@/lib/exams/capability-gate";
import { BLUEPRINT_RESPONSE_KEY } from "@/lib/exams/constants";

import { resetDisposableIntegrationDatabase } from "./support/reset-disposable-database";

const LEARNER_ID = "active-exam-learner";
const OTHER_ID = "active-exam-other";
const EVERY_STATUS = examSession.status.enumValues;

async function seedExam(index: number, input: {
  userId?: string;
  status: (typeof EVERY_STATUS)[number];
  answer?: Record<string, unknown> | null;
}) {
  const attemptId = `91000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  const sessionId = `92000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  const userId = input.userId ?? LEARNER_ID;
  await db.insert(attempt).values({ id: attemptId, userId, kind: "exam", status: "in_progress", policyVersion: "formal-exam-v1", contentVersion: "published:reviewed-v1:1.0.0" });
  await db.insert(examSession).values({
    id: sessionId, attemptId, userId, status: input.status,
    serverStartedAt: new Date(Date.UTC(2026, 6, 12, 9, index)),
  });
  const answer = input.answer === undefined
    ? { snapshot: { courseTitle: `Course ${index}`, moduleTitle: `Module ${index}` } }
    : input.answer;
  if (answer) {
    await db.insert(response).values([
      { attemptId, itemKey: BLUEPRINT_RESPONSE_KEY, revision: 1, answer, source: "server" },
      { attemptId, itemKey: "q1", revision: 1, answer: { text: "private answer" } },
    ]);
  }
  return sessionId;
}

beforeEach(async () => {
  if (process.env.INTEGRATION_TEST !== "1" || !/\/learncoding_integration(?:\?|$)/.test(process.env.DATABASE_URL ?? "")) {
    throw new Error("Active exam tests require the disposable integration database.");
  }
  await resetDisposableIntegrationDatabase(pool);
  await db.insert(user).values([
    { id: LEARNER_ID, name: "Learner", email: "active-exam@integration.invalid", role: "learner", status: "active" },
    { id: OTHER_ID, name: "Other", email: "active-exam-other@integration.invalid", role: "learner", status: "active" },
  ]);
});

afterAll(async () => { await pool.end(); });

describe("active exam lookup on PostgreSQL", () => {
  it("names the learner's own exam and nobody else's", async () => {
    await seedExam(1, { userId: OTHER_ID, status: "active" });
    await expect(findActiveExam(LEARNER_ID)).resolves.toBeNull();
    const sessionId = await seedExam(2, { status: "active" });
    await expect(findActiveExam(LEARNER_ID)).resolves.toEqual({
      sessionId, courseTitle: "Course 2", moduleTitle: "Module 2",
    });
  });

  it("agrees with the server's closed-book gate for every session status", async () => {
    for (const [index, status] of EVERY_STATUS.entries()) {
      await resetDisposableIntegrationDatabase(pool);
      await db.insert(user).values({ id: LEARNER_ID, name: "Learner", email: "active-exam@integration.invalid", role: "learner", status: "active" });
      await seedExam(index + 1, { status });
      const locked = (await findActiveExam(LEARNER_ID)) !== null;
      const gate = await gateClosedBookCapability(LEARNER_ID, "ai_tutor");
      expect({ status, locked }).toEqual({ status, locked: !gate.allowed });
    }
  });

  it.each([
    ["is missing", null],
    ["has no titles", { snapshot: { items: [] } }],
    ["has an unexpected shape", { snapshot: "damaged" }],
  ])("still reports the exam when its stored form %s", async (_label, answer) => {
    const sessionId = await seedExam(1, { status: "active", answer });
    await expect(findActiveExam(LEARNER_ID)).resolves.toEqual({
      sessionId, courseTitle: "Formal exam", moduleTitle: "Current module",
    });
  });
});
