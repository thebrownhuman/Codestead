import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ listCourses: vi.fn(), listPublishedCourseStages: vi.fn() }));
vi.mock("@/lib/content", () => ({ createContentRepository: () => ({ listCourses: mocks.listCourses }) }));
vi.mock("@/lib/curriculum-publication/runtime", () => ({ listPublishedCourseStages: mocks.listPublishedCourseStages }));
vi.mock("@/components/courses/course-catalog", () => ({ CourseCatalog: () => null }));

import CoursesPage from "../page";

beforeEach(() => {
  mocks.listCourses.mockResolvedValue([{
    id: "python", title: "Python", summary: "Learn Python", status: "beta",
    audience: { level: "beginner", assumed_knowledge: ["a long list"], target_capability: "Work alone" },
    modules: [{ id: "m1", skills: [{ id: "python.loops" }] }, { id: "m2", skills: [] }],
    coverage_summary: { total_skills: 1, required_skills: 1 },
  }]);
  mocks.listPublishedCourseStages.mockResolvedValue(new Map([["python", "verified"]]));
});

it("sends one small summary per course to the browser, with the published stage", async () => {
  const page = await CoursesPage();
  expect(page.props.courses).toEqual([
    { id: "python", title: "Python", summary: "Learn Python", status: "verified", level: "beginner", modules: 2, skills: 1 },
  ]);
});

it("keeps the stage from the content when the published stages cannot be read", async () => {
  mocks.listPublishedCourseStages.mockRejectedValue(new Error("database is down"));
  expect((await CoursesPage()).props.courses[0].status).toBe("beta");
});
