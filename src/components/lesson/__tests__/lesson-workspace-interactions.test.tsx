import path from "node:path";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ContentRepository,
  type AtomicSkill,
  type AuthoredFallbackLessonBlueprint,
  type AuthoredLesson,
} from "@/lib/content";
import { CodeLab, LessonWorkspace, Visualizer, selectActiveLessonSection } from "../lesson-workspace";
import { TutorLessonProvider } from "../tutor-context";
import { TutorLauncherHost } from "../tutor-panel";

// Patch now lives in the app shell; lesson tests mount him beside the workspace.
function renderWithPatch(ui: React.ReactElement) {
  return render(<TutorLessonProvider>{ui}<TutorLauncherHost /></TutorLessonProvider>);
}

vi.mock("../self-hosted-monaco-editor", () => ({
  default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) =>
    <textarea aria-label="Mock code editor" value={value} onChange={(event) => onChange(event.target.value)} />,
}));

let blueprint: AuthoredFallbackLessonBlueprint;
let skill: AtomicSkill;
let authoredLesson: AuthoredLesson;

beforeAll(async () => {
  const repository = new ContentRepository({ contentRoot: path.resolve(process.cwd(), "content") });
  skill = (await repository.getSkill("pf.computing.program"))!;
  authoredLesson = (await repository.getAuthoredLesson(skill.id))!;
  blueprint = await repository.compileLessonBlueprint(skill.id);
});

afterEach(() => {
  document.documentElement.style.removeProperty("scroll-padding-top");
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const baseProps = () => ({
  courseId: blueprint.courseId,
  skill,
  courseTitle: "Programming Foundations",
  moduleTitle: "Programs and computers",
  previousHref: "/courses/programming-foundations/skills/previous",
  nextHref: "/courses/programming-foundations/skills/next",
});

describe("lesson workspace interactions", () => {
  it("preserves indentation and computed whitespace in visualizer code lines", () => {
    const artifact = ["    four", "        eight", "\ttab"];
    const { container } = render(<Visualizer trace={{ ...authoredLesson.trace, artifact }} />);
    const lines = container.querySelectorAll("code");
    artifact.forEach((line, index) => {
      expect(lines[index].textContent).toBe(`${index + 1}${line}`);
      expect(getComputedStyle(lines[index]).whiteSpace).toBe("pre");
    });
  });

  it("numbers all nine lesson stages and selects anchors immediately", () => {
    render(<LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />);
    const predict = screen.getByRole("link", { name: /1\s*Predict/ });
    const examples = screen.getByRole("link", { name: /3\s*Worked examples/ });
    expect(predict).toHaveAttribute("href", "#predict");
    fireEvent.click(examples);
    expect(examples).toHaveAttribute("aria-current", "location");
    expect(screen.getByRole("link", { name: /9\s*Sources/ })).toHaveAttribute("href", "#source-provenance");
  });

  it("recomputes all section positions on scroll, selects the last at bottom, and cancels pending frames", () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frames.push(callback); return frames.length; });
    const cancel = vi.spyOn(window, "cancelAnimationFrame");
    document.documentElement.style.scrollPaddingTop = "110px";
    const positions: Record<string, number> = { predict: -400, explain: -100, "worked-examples": 105, trace: 600, misconceptions: 900, "transfer-practice": 1200, remediation: 1500, recap: 1800, "source-provenance": 2100 };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { top: positions[this.id] ?? 0, bottom: this.tagName === "HEADER" ? 90 : 0 } as DOMRect;
    });
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(3000);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    const scrollY = vi.spyOn(window, "scrollY", "get").mockReturnValue(0);
    const view = render(<LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />);
    act(() => frames.shift()!(0));
    expect(screen.getByRole("link", { name: /3\s*Worked examples/ })).toHaveAttribute("aria-current", "location");
    positions.trace = 85;
    fireEvent.scroll(window);
    act(() => frames.shift()!(0));
    expect(screen.getByRole("link", { name: /4\s*Trace/ })).toHaveAttribute("aria-current", "location");
    scrollY.mockReturnValue(2200);
    fireEvent.scroll(window);
    act(() => frames.shift()!(0));
    expect(screen.getByRole("link", { name: /9\s*Sources/ })).toHaveAttribute("aria-current", "location");
    fireEvent.scroll(window);
    view.unmount();
    expect(cancel).toHaveBeenCalled();
  });

  it("selects the latest heading at the reading top and the last section at the bottom", () => {
    const sections = [{ id: "predict", top: -400 }, { id: "explain", top: -100 }, { id: "worked-examples", top: 95 }, { id: "trace", top: 600 }];
    expect(selectActiveLessonSection(sections, 90, false)).toBe("worked-examples");
    expect(selectActiveLessonSection(sections, 90, true)).toBe("trace");
    expect(selectActiveLessonSection(sections.map((section) => ({ ...section, top: section.top + 1000 })), 90, false)).toBe("predict");
    expect(selectActiveLessonSection([], 90, false)).toBeUndefined();
  });

  it("cancels a pending fallback reflection transition on unmount", () => {
    vi.useFakeTimers();
    const schedule = vi.spyOn(globalThis, "setTimeout");
    const cancel = vi.spyOn(globalThis, "clearTimeout");
    const { unmount } = render(<LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />);
    fireEvent.click(screen.getByRole("tab", { name: /Quest/i }));
    fireEvent.change(screen.getByPlaceholderText(/reasoning or code fragment/i), {
      target: { value: "Describe a before-and-after state." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Run action/i }));
    const transition = schedule.mock.calls.findIndex(([, delay]) => delay === 500);
    expect(transition).toBeGreaterThanOrEqual(0);
    const timer = schedule.mock.results[transition].value;
    unmount();
    expect(cancel).toHaveBeenCalledWith(timer);
  });
  it("stops visualizer timers at the last step and releases them on unmount", async () => {
    vi.useFakeTimers();
    const { unmount } = render(<Visualizer trace={authoredLesson.trace} />);
    fireEvent.click(screen.getByRole("button", { name: "Play visualizer" }));
    for (let step = 1; step < authoredLesson.trace.steps.length; step++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    }
    expect(screen.getByRole("button", { name: "Play visualizer" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next visualizer step" })).toBeDisabled();
    expect(vi.getTimerCount()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Restart visualizer" }));
    fireEvent.click(screen.getByRole("button", { name: "Play visualizer" }));
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("advances fallback reflections once, finishes clearly, and supports replay", async () => {
    vi.useFakeTimers();
    render(<LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />);
    fireEvent.click(screen.getByRole("tab", { name: /Quest/i }));
    for (let step = 0; step < 3; step++) {
      fireEvent.change(screen.getByPlaceholderText(/reasoning or code fragment/i), {
        target: { value: "Describe a before-and-after state." },
      });
      const run = screen.getByRole("button", { name: step === 2 ? /Finish quest/i : /Run action/i });
      fireEvent.click(run);
      fireEvent.click(run);
      if (step < 2) {
        expect(run).toBeDisabled();
        await act(async () => { await vi.advanceTimersByTimeAsync(500); });
        expect(screen.getByText(`Logic quest · stage ${step + 2} of 3`)).toBeInTheDocument();
      }
    }
    expect(screen.getByRole("heading", { name: "Reflection quest complete" })).toBeInTheDocument();
    expect(screen.getByText(/No evidence, mastery, or XP was awarded/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Replay reflection/i }));
    expect(screen.getByText("Logic quest · stage 1 of 3")).toBeInTheDocument();
  });

  it("switches an authored pilot between lesson, visualizer, and quest modes", async () => {
    const user = userEvent.setup();
    render(<LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />);

    expect(screen.getByText("Topic checkpoint · one reviewed MCQ")).toBeInTheDocument();
    expect(screen.getByText(/Only an independently human-reviewed question from the current publication/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start checkpoint" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show one hint" })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "One reviewed MCQ for this topic" }))
      .queryByRole("button", { name: /help|hint/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Visualize/i }));
    expect(screen.getByText("Topic trace visualizer")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next visualizer step" }));
    expect(screen.getByText(new RegExp(`Step 2: ${authoredLesson.trace.steps[1]!.focus}`))).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Play visualizer" }));
    expect(screen.getByRole("button", { name: "Pause visualizer" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Restart visualizer" }));
    expect(screen.getByText(new RegExp(`Step 1: ${authoredLesson.trace.steps[0]!.focus}`))).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Quest/i }));
    expect(screen.getByText("Restore the control panel")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Run action/i }));
    expect(screen.getByText(/at least one complete idea/i)).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText(/reasoning or code fragment/i), "The output changes from unknown to 91.");
    await user.click(screen.getByRole("button", { name: /Run action/i }));
    expect(screen.getByText(/No evidence is saved/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Use a hint/i }));
    expect(screen.getByText(/before-and-after state/i)).toBeInTheDocument();
  });

  it.each(["authored", "blueprint"] as const)("keeps started work when a learner looks at another tab (%s lesson)", async (kind) => {
    const user = userEvent.setup();
    render(kind === "authored"
      ? <LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />
      : <LessonWorkspace {...baseProps()} blueprint={blueprint} />);
    const open = (name: string) => user.click(screen.getByRole("tab", { name }));

    const checkpoint = screen.getByRole("button", { name: "Start checkpoint" });
    expect(screen.queryByPlaceholderText(/reasoning or code fragment/i)).not.toBeInTheDocument();
    await open("Quest");
    expect(checkpoint).toBeInTheDocument();
    expect(checkpoint).not.toBeVisible();
    await user.type(screen.getByPlaceholderText(/reasoning or code fragment/i), "Half an answer");
    await open("Practice");
    const practice = within(screen.getByRole("tabpanel")).getAllByRole("button")[0]!;
    await open("Code");
    const editor = await screen.findByRole("textbox", { name: "Mock code editor" });
    await open("Lesson");
    expect(checkpoint).toBeVisible();
    expect(editor).toBeInTheDocument();
    expect(editor).not.toBeVisible();

    await open("Practice");
    expect(practice).toBeVisible();
    await open("Quest");
    expect(screen.getByPlaceholderText(/reasoning or code fragment/i)).toHaveValue("Half an answer");
  });

  it("implements the keyboard tab pattern for learning modes", async () => {
    const user = userEvent.setup();
    render(<LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />);

    const lesson = screen.getByRole("tab", { name: "Lesson" });
    lesson.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Practice" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Practice" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Practice" })).toBeInTheDocument();
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "Quest" })).toHaveFocus();
  });

  it("sends valid idempotent Codestead requests and keeps later messages in the same thread", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Testing Library detects fake timers through its Jest-compatible adapter.
    vi.stubGlobal("jest", vi);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const threadId = "b3000000-0000-4000-8000-000000000001";
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(
        JSON.stringify({
          callId: "call-1",
          content: "Start by naming the method separately from its source.",
          threadId,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({
          callId: "call-2",
          content: "A source file stores the instructions you write.",
          threadId,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ));
    renderWithPatch(<LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />);

    await user.click(screen.getByRole("button", { name: "Open Patch" }));
    expect(screen.getByRole("dialog", { name: "Patch" })).toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "Message Patch" });
    await user.click(input);
    await user.paste("Why are they different?");
    await user.keyboard("{Enter}");
    await screen.findByText(/Start by naming the method/i, undefined, { timeout: 3000 });
    await user.click(input);
    await user.paste("What is source code?");
    await user.keyboard("{Enter}");
    await screen.findByText(/source file stores/i, undefined, { timeout: 3000 });

    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, string>;
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as Record<string, string>;
    expect(firstBody).toMatchObject({
      courseId: blueprint.courseId,
      skillId: skill.id,
      message: "Why are they different?",
    });
    expect(firstBody.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(firstBody).not.toHaveProperty("threadId");
    expect(secondBody).toMatchObject({
      courseId: blueprint.courseId,
      skillId: skill.id,
      message: "What is source code?",
      threadId,
    });
    expect(secondBody.requestId).not.toBe(firstBody.requestId);
    await user.click(screen.getByRole("button", { name: "Minimize tutor" }));
    expect(screen.queryByRole("textbox", { name: "Message Patch" })).not.toBeInTheDocument();
  });

  it("introduces Patch as a ready learning pet and lets starter prompts prepare a message", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, "fetch");
    renderWithPatch(<LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />);

    const trigger = screen.getByRole("button", { name: "Open Patch" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);

    expect(trigger).not.toBeInTheDocument();
    expect(screen.getByTestId("codestead-mentor-pet")).toHaveAttribute("data-state", "ready");
    expect(within(screen.getByRole("dialog", { name: "Patch" })).getByRole("status")).toBeEmptyDOMElement();

    await user.click(screen.getByRole("button", { name: `Explain ${skill.title} simply` }));
    expect(screen.getByRole("textbox", { name: "Message Patch" }))
      .toHaveValue(`Explain ${skill.title} in plain words.`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows Patch thinking while a mentor response is in flight", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Testing Library detects fake timers through its Jest-compatible adapter.
    vi.stubGlobal("jest", vi);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let resolveResponse!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => { resolveResponse = resolve; });
    vi.spyOn(globalThis, "fetch").mockReturnValueOnce(response);
    renderWithPatch(<LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />);

    await user.click(screen.getByRole("button", { name: "Open Patch" }));
    await user.click(screen.getByRole("textbox", { name: "Message Patch" }));
    await user.paste("Help me understand");
    await user.keyboard("{Enter}");

    expect(screen.getByTestId("codestead-mentor-pet")).toHaveAttribute("data-state", "thinking");
    expect(screen.getByText("Reading…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();

    resolveResponse(new Response(JSON.stringify({
      callId: "call-patch",
      content: "Let us unpack it together.",
      threadId: "b3000000-0000-4000-8000-000000000003",
    }), { status: 200, headers: { "content-type": "application/json" } }));
    await screen.findByText("Let us unpack it together.", undefined, { timeout: 3000 });
    await waitFor(() => expect(screen.getByTestId("codestead-mentor-pet")).toHaveAttribute("data-state", "ready"));
  });

  it("returns keyboard focus to the mentor trigger when Escape closes the cockpit", async () => {
    const user = userEvent.setup();
    renderWithPatch(<LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />);

    const trigger = screen.getByRole("button", { name: "Open Patch" });
    await user.click(trigger);
    const composer = screen.getByRole("textbox", { name: "Message Patch" });
    composer.focus();
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog", { name: "Patch" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Open Patch" })).toHaveFocus());
  });

  it("reuses the exact Codestead request when the first transport response is lost", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Testing Library detects fake timers through its Jest-compatible adapter.
    vi.stubGlobal("jest", vi);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({
          content: "Let us recover with one small question.",
          threadId: "b3000000-0000-4000-8000-000000000002",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ));
    renderWithPatch(<LessonWorkspace {...baseProps()} authoredLesson={authoredLesson} />);

    await user.click(screen.getByRole("button", { name: "Open Patch" }));
    await user.click(screen.getByRole("textbox", { name: "Message Patch" }));
    await user.paste("Please explain again");
    await user.keyboard("{Enter}");

    await screen.findByText(/recover with one small question/i, undefined, { timeout: 3000 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(fetchMock.mock.calls[0]?.[1]?.body);
  });

  it("navigates deterministic fallback blocks when no authored lesson exists", async () => {
    const user = userEvent.setup();
    render(<LessonWorkspace {...baseProps()} blueprint={blueprint} />);

    expect(screen.getByRole("heading", { name: "Observable objective" })).toBeInTheDocument();
    expect(screen.getByText("Topic checkpoint · one reviewed MCQ")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start checkpoint" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Mark read & continue/i }));
    expect(screen.getByRole("heading", { name: "Plain-language mental model seed" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Previous/i }));
    expect(screen.getByRole("heading", { name: "Observable objective" })).toBeInTheDocument();
    const transferOutline = screen.getByRole("button", { name: /Transfer activity specification/i });
    await user.click(transferOutline);
    expect(screen.getByText(/surface-different context/i)).toBeInTheDocument();
  });

  it("runs and resets code through the server runner endpoint, including offline failure", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { clientRequestId: string };
        return new Response(
          JSON.stringify({ requestId: body.clientRequestId, status: "complete", stdout: "Ready\n" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      })
      .mockRejectedValueOnce(new Error("offline"));
    const { rerender } = render(<CodeLab courseId="javascript" skillId="js.basics" />);

    fireEvent.change(await screen.findByRole("textbox", { name: "Mock code editor" }), {
      target: { value: "console.log('Changed');" },
    });
    await user.click(screen.getByRole("button", { name: /Run/i }));
    expect(await screen.findByText("Ready", { exact: false, selector: "pre" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Reset/i }));
    await user.click(screen.getByRole("button", { name: "Reset JavaScript draft" }));
    expect((screen.getByRole("textbox", { name: "Mock code editor" }) as HTMLTextAreaElement).value)
      .toContain("Ready");

    rerender(<CodeLab courseId="javascript" skillId="js.basics.second" />);
    await user.click(screen.getByRole("button", { name: /Run/i }));
    await waitFor(() => expect(screen.getByText(/isolated runner could not be reached/i)).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
