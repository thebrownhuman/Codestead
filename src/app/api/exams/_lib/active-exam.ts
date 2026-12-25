import { and, desc, eq, inArray, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { examSession, response as examResponse } from "@/lib/db/schema";
import { CLOSED_BOOK_EXAM_STATUSES } from "@/lib/exams/capability-gate";
import { BLUEPRINT_RESPONSE_KEY } from "@/lib/exams/constants";

export interface ActiveExam {
  readonly sessionId: string;
  readonly courseTitle: string;
  readonly moduleTitle: string;
}

/**
 * The exam that keeps this learner's other pages locked, if any. Every open tab
 * asks for it every few seconds, so it is one small query. It uses the same
 * statuses as the server's closed-book gate, and an exam whose stored form
 * cannot be read still counts.
 */
export async function findActiveExam(userId: string): Promise<ActiveExam | null> {
  const [active] = await db
    .select({
      sessionId: examSession.id,
      courseTitle: sql<string | null>`${examResponse.answer}->'snapshot'->>'courseTitle'`,
      moduleTitle: sql<string | null>`${examResponse.answer}->'snapshot'->>'moduleTitle'`,
    })
    .from(examSession)
    .leftJoin(examResponse, and(
      eq(examResponse.attemptId, examSession.attemptId),
      eq(examResponse.itemKey, BLUEPRINT_RESPONSE_KEY),
    ))
    .where(and(
      eq(examSession.userId, userId),
      inArray(examSession.status, CLOSED_BOOK_EXAM_STATUSES),
    ))
    .orderBy(desc(examSession.serverStartedAt), desc(examSession.id))
    .limit(1);
  if (!active) return null;
  return {
    sessionId: active.sessionId,
    courseTitle: active.courseTitle || "Formal exam",
    moduleTitle: active.moduleTitle || "Current module",
  };
}
