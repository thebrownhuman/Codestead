import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as coursePageModule from "../page";

const mocks = vi.hoisted(() => ({
  getCourse: vi.fn(),
  listPublishedCourseStages: vi.fn(),
}));

vi.mock("@/lib/content", () => ({
  createContentRepository: () => ({ getCourse: mocks.getCourse }),
}));
vi.mock("@/lib/curriculum-publication/runtime", () => ({
  listPublishedCourseStages: mocks.listPublishedCourseStages,
}));

function courseWith(coverage: { covered: number; total_skills: number }) {
  return {
    id: "dsa",
    title: "Data Structures and Algorithms",
    summary: "Summary",
    status: "beta",
    version: "1.0.0",
    audience: { target_capability: "Solve problems" },
    runtime: { toolchain: ["C++"] },
    coverage_summary: coverage,
    modules: [],
    scope: { includes: [] },
    authoritative_sources: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listPublishedCourseStages.mockResolvedValue(new Map());
});

describe("course page coverage", () => {
  it("shows 0% instead of NaN% when a course has no skills", async () => {
    mocks.getCourse.mockResolvedValue(courseWith({ covered: 0, total_skills: 0 }));
    const { container } = render(await coursePageModule.default({ params: Promise.resolve({ courseId: "dsa" }) }));
    expect(screen.getByText("0%")).toBeTruthy();
    expect(container.textContent).not.toContain("NaN");
    expect(container.innerHTML).not.toContain("NaN");
  });

  it("rounds declared coverage for a normal course", async () => {
    mocks.getCourse.mockResolvedValue(courseWith({ covered: 2, total_skills: 3 }));
    render(await coursePageModule.default({ params: Promise.resolve({ courseId: "dsa" }) }));
    expect(screen.getByText("67%")).toBeTruthy();
  });

  it("does not export a no-op generateStaticParams (the root layout is dynamic)", () => {
    expect("generateStaticParams" in coursePageModule).toBe(false);
  });
});
