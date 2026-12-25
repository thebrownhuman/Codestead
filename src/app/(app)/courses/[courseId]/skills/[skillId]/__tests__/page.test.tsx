import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SkillPage from "../page";

const mocks = vi.hoisted(() => ({
  compileLessonBlueprint: vi.fn(),
  getAuthoredLesson: vi.fn(),
  getCourse: vi.fn(),
  getDsaImplementationLanguage: vi.fn(),
  getSkillLocation: vi.fn(),
  isApplicationAuthRequired: vi.fn(),
  lessonWorkspace: vi.fn(),
  listAssessmentBanks: vi.fn(),
  listPublishedCourseStages: vi.fn(),
  requireAuth: vi.fn(),
}));

vi.mock("@/components/lesson/lesson-workspace", () => ({
  DsaLanguageRequired: () => <div role="alert">DSA setup required</div>,
  LessonWorkspace: (props: Record<string, unknown>) => {
    mocks.lessonWorkspace(props);
    return <div data-testid="lesson-workspace" />;
  },
}));

vi.mock("@/lib/content", () => ({
  createContentRepository: () => ({
    compileLessonBlueprint: mocks.compileLessonBlueprint,
    getAuthoredLesson: mocks.getAuthoredLesson,
    getCourse: mocks.getCourse,
    getSkillLocation: mocks.getSkillLocation,
    listAssessmentBanks: mocks.listAssessmentBanks,
  }),
  toLearnerAssessmentBank: vi.fn(),
  toLearnerLessonPayload: (entry: { lesson: unknown }) => entry.lesson,
}));
vi.mock("@/lib/curriculum-publication/runtime", () => ({
  listPublishedCourseStages: mocks.listPublishedCourseStages,
}));

vi.mock("@/lib/http/authz", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/learning-service/runtime", () => ({
  learningService: { getDsaImplementationLanguage: mocks.getDsaImplementationLanguage },
}));
vi.mock("@/lib/security/runtime-policy", () => ({
  isApplicationAuthRequired: mocks.isApplicationAuthRequired,
}));

const skill = { id: "dsa.arrays", title: "Arrays" };
const course = {
  id: "dsa",
  title: "Data Structures and Algorithms",
  modules: [{ skills: [skill] }],
};
const location = {
  course: { id: "dsa" },
  module: { title: "Arrays" },
  skill,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCourse.mockResolvedValue(course);
  mocks.getSkillLocation.mockResolvedValue(location);
  mocks.compileLessonBlueprint.mockResolvedValue({ courseId: "dsa" });
  mocks.getAuthoredLesson.mockResolvedValue(null);
  mocks.listAssessmentBanks.mockResolvedValue([]);
  mocks.listPublishedCourseStages.mockResolvedValue(new Map([["dsa", "beta"]]));
  mocks.requireAuth.mockResolvedValue({ session: { user: { id: "learner-1" } } });
  mocks.isApplicationAuthRequired.mockReturnValue(true);
});

afterEach(() => vi.unstubAllEnvs());

describe("DSA skill page language binding", () => {
  it("passes the server-selected Piston label into lesson code labs", async () => {
    vi.stubEnv("CODE_RUNNER_PROVIDER", "piston");
    mocks.getDsaImplementationLanguage.mockResolvedValue("Python");
    render(await SkillPage({ params: Promise.resolve({ courseId: "dsa", skillId: "dsa.arrays" }) }));
    expect(mocks.lessonWorkspace).toHaveBeenCalledWith(expect.objectContaining({
      runnerLabel: "isolated Piston runner",
    }));
  });
  it.each([
    ["C", "c"],
    ["C++", "cpp"],
    ["Java", "java"],
    ["Python", "python"],
  ] as const)("binds authenticated %s enrollment to %s lesson runner", async (language, runnerSlug) => {
    mocks.getDsaImplementationLanguage.mockResolvedValue(language);

    render(await SkillPage({ params: Promise.resolve({ courseId: "dsa", skillId: "dsa.arrays" }) }));

    expect(screen.getByTestId("lesson-workspace")).toBeInTheDocument();
    expect(mocks.compileLessonBlueprint).toHaveBeenCalledWith("dsa.arrays", {
      selectedLanguage: language,
    });
    expect(mocks.lessonWorkspace).toHaveBeenCalledWith(expect.objectContaining({
      dsaRunnerLanguage: runnerSlug,
    }));
  });

  it("shows an explicit gate and does not compile a generic DSA lesson when language is missing", async () => {
    mocks.getDsaImplementationLanguage.mockResolvedValue(null);

    render(await SkillPage({ params: Promise.resolve({ courseId: "dsa", skillId: "dsa.arrays" }) }));

    expect(screen.getByRole("alert")).toHaveTextContent("DSA setup required");
    expect(mocks.compileLessonBlueprint).not.toHaveBeenCalled();
    expect(mocks.lessonWorkspace).not.toHaveBeenCalled();
  });

  it("uses C++ only for the explicit unauthenticated demo catalog", async () => {
    mocks.isApplicationAuthRequired.mockReturnValue(false);

    render(await SkillPage({ params: Promise.resolve({ courseId: "dsa", skillId: "dsa.arrays" }) }));

    expect(mocks.requireAuth).not.toHaveBeenCalled();
    expect(mocks.getDsaImplementationLanguage).not.toHaveBeenCalled();
    expect(mocks.compileLessonBlueprint).toHaveBeenCalledWith("dsa.arrays", {
      selectedLanguage: "C++",
    });
    expect(mocks.lessonWorkspace).toHaveBeenCalledWith(expect.objectContaining({
      dsaRunnerLanguage: "cpp",
    }));
  });
});

describe("skill page content loading", () => {
  const params = () => Promise.resolve({ courseId: "dsa", skillId: "dsa.arrays" });
  beforeEach(() => mocks.getDsaImplementationLanguage.mockResolvedValue("Java"));

  it("neither compiles nor sends the fallback lesson when an authored one exists", async () => {
    const lesson = { id: "authored-arrays" };
    mocks.getAuthoredLesson.mockResolvedValue({ lesson });
    render(await SkillPage({ params: params() }));
    expect(mocks.compileLessonBlueprint).not.toHaveBeenCalled();
    const props = mocks.lessonWorkspace.mock.calls[0]![0] as Record<string, unknown>;
    expect(props).toMatchObject({ authoredLesson: lesson, courseId: "dsa", publishedStage: "beta" });
    expect(props.blueprint).toBeUndefined();
  });

  it("sends the compiled fallback lesson when there is no authored one", async () => {
    render(await SkillPage({ params: params() }));
    const props = mocks.lessonWorkspace.mock.calls[0]![0] as Record<string, unknown>;
    expect(props).toMatchObject({ blueprint: { courseId: "dsa" }, courseId: "dsa" });
    expect(props.authoredLesson).toBeUndefined();
  });

  it("asks for the lesson, its questions and the published stage at the same time", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    mocks.listPublishedCourseStages.mockImplementation(async () => { await held; return new Map(); });
    mocks.getAuthoredLesson.mockImplementation(async () => { await held; return null; });
    mocks.listAssessmentBanks.mockImplementation(async () => { await held; return []; });
    const page = SkillPage({ params: params() });
    await vi.waitFor(() => {
      expect(mocks.listPublishedCourseStages).toHaveBeenCalledOnce();
      expect(mocks.getAuthoredLesson).toHaveBeenCalledOnce();
      expect(mocks.listAssessmentBanks).toHaveBeenCalledOnce();
    });
    release();
    render(await page);
    expect(mocks.lessonWorkspace).toHaveBeenCalledWith(expect.objectContaining({ publishedStage: undefined }));
  });

  it("still opens the lesson when the published stage cannot be read", async () => {
    mocks.listPublishedCourseStages.mockRejectedValue(new Error("database down"));
    render(await SkillPage({ params: params() }));
    expect(mocks.lessonWorkspace).toHaveBeenCalledWith(expect.objectContaining({ publishedStage: undefined }));
  });
});

describe("skill page malformed skill id", () => {
  it("returns 404 instead of a URIError 500 for a malformed percent-encoded id", async () => {
    const result = SkillPage({ params: Promise.resolve({ courseId: "dsa", skillId: "%E0%A4" }) });
    await expect(result).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    expect(mocks.getSkillLocation).not.toHaveBeenCalled();
  });
});
