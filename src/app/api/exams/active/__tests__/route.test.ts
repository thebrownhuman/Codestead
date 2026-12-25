import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireAuth: vi.fn(), findActiveExam: vi.fn() }));

vi.mock("@/lib/http/authz", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/app/api/exams/_lib/active-exam", () => ({ findActiveExam: mocks.findActiveExam }));
vi.mock("@/app/api/exams/_lib/service", () => ({ ExamServiceError: class ExamServiceError extends Error {} }));

import { GET } from "../route";

describe("active exam route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue({ session: { user: { id: "learner-1" } } });
  });

  it("looks up only the signed-in learner and is never cached", async () => {
    const exam = { sessionId: "exam-1", courseTitle: "Python", moduleTitle: "Control flow" };
    mocks.findActiveExam.mockResolvedValue(exam);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ exam });
    expect(mocks.findActiveExam).toHaveBeenCalledExactlyOnceWith("learner-1");
  });

  it("answers null when no exam is active", async () => {
    mocks.findActiveExam.mockResolvedValue(null);
    await expect((await GET()).json()).resolves.toEqual({ exam: null });
  });

  it("returns the sign-in refusal without a lookup", async () => {
    mocks.requireAuth.mockResolvedValue({ session: null, response: NextResponse.json({}, { status: 401 }) });
    expect((await GET()).status).toBe(401);
    expect(mocks.findActiveExam).not.toHaveBeenCalled();
  });

  it("fails without claiming that no exam is active", async () => {
    mocks.findActiveExam.mockRejectedValue(new Error("private database detail"));
    const response = await GET();
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).not.toContain("private database detail");
    expect(JSON.parse(body)).not.toHaveProperty("exam");
  });
});
