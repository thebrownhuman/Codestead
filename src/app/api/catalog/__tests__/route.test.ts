import { NextResponse } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireAuth: vi.fn(), listCourses: vi.fn(), createRepository: vi.fn() }));
vi.mock("@/lib/http/authz", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/content", () => ({ createContentRepository: mocks.createRepository }));

import { GET } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createRepository.mockReturnValue({ listCourses: mocks.listCourses });
  mocks.listCourses.mockResolvedValue([{
    id: "python", title: "Python", summary: "not needed for search",
    modules: [{ title: "Basics", skills: [{ id: "python.loops", title: "Loops", description: "not needed" }] }],
  }]);
});

it("does not read the course content for a signed-out caller", async () => {
  mocks.requireAuth.mockResolvedValue({ session: null, response: NextResponse.json({ error: "Authentication required." }, { status: 401 }) });
  expect((await GET()).status).toBe(401);
  expect(mocks.createRepository).not.toHaveBeenCalled();
});

it("returns only the ids and titles that the search box shows", async () => {
  mocks.requireAuth.mockResolvedValue({ session: { user: { id: "learner" } } });
  const response = await GET();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({
    courses: [{ id: "python", title: "Python", skills: [{ id: "python.loops", title: "Loops" }] }],
  });
  expect(mocks.listCourses).toHaveBeenCalledWith({ status: ["beta", "verified"] });
});
