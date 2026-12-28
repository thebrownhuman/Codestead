import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const parses = vi.hoisted(() => [] as string[]);
vi.mock("../tutor-context", () => ({ useTutorLesson: () => null }));
vi.mock("react-markdown", () => ({ default: ({ children }: { children: string }) => { parses.push(children); return <p>{children}</p>; } }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const box = () => screen.getByRole("textbox", { name: "Message Patch" });
const saved = () => window.localStorage.getItem("codestead.tutor-window");
async function launch() {
  const { TutorLauncher } = await import("../tutor-panel");
  render(<TutorLauncher />);
}
function open() {
  fireEvent.click(screen.getByRole("button", { name: "Open Patch" }));
  return screen.getByRole("dialog", { name: "Patch" });
}
function send(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
}

beforeEach(() => {
  parses.length = 0;
  vi.resetModules();
  window.localStorage.clear();
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query.includes("reduced-motion"), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});
afterEach(() => {
  vi.doUnmock("../tutor-parts");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.localStorage.clear();
});

it("loads the reply renderer when the chat opens, not with the page", async () => {
  const loaded = vi.fn();
  vi.doMock("../tutor-parts", () => { loaded(); return { TutorMarkdown: () => null, ContactAdminButton: () => null }; });
  await launch();
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  expect(loaded).not.toHaveBeenCalled();
  open();
  await waitFor(() => expect(loaded).toHaveBeenCalledTimes(1));
});

it("still shows replies and a way to the administrator when the reply renderer cannot be loaded", async () => {
  vi.doMock("../tutor-parts", () => { throw new Error("chunk load failed"); });
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(json({ content: "Use **one** loop", threadId: "thread-1" }))
    .mockResolvedValueOnce(json({ error: "Provider unavailable" }, 502)));
  await launch();
  const panel = open();
  send("Explain loops");
  expect(await screen.findByText("Use **one** loop")).toBeInTheDocument();
  await waitFor(() => expect(box()).toHaveFocus());
  send("Explain more");
  expect(await screen.findByText(/Provider unavailable/)).toBeInTheDocument();
  expect(within(panel).getByRole("link", { name: "Contact admin" })).toHaveAttribute("href", "/requests");
});

it("does not parse finished replies again while the next one appears or the learner types", async () => {
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  const second = "b".repeat(2_000);
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(json({ content: "First reply", threadId: "thread-1", callId: "1" }))
    .mockResolvedValueOnce(json({ content: second, threadId: "thread-1", callId: "2" })));
  await launch();
  open();
  send("One");
  const pet = screen.getByTestId("codestead-mentor-pet");
  await screen.findByText("First reply", undefined, { timeout: 4_000 });
  await waitFor(() => expect(pet).toHaveAttribute("data-state", "ready"));
  // Until the renderer has loaded, the reply is shown as plain text.
  await waitFor(() => expect(parses).toContain("First reply"), { timeout: 4_000 });
  parses.length = 0;

  fireEvent.change(box(), { target: { value: "T" } });
  fireEvent.change(box(), { target: { value: "Tw" } });
  expect(parses).toEqual([]);

  send("Two");
  await screen.findByText(second, undefined, { timeout: 4_000 });
  await waitFor(() => expect(pet).toHaveAttribute("data-state", "ready"));
  expect(parses.filter((text) => text === "First reply")).toEqual([]);
  expect(parses.length).toBeGreaterThan(5);
  expect(parses.length).toBeLessThanOrEqual(25);
});

it("saves the window position once, when the drag ends", async () => {
  await launch();
  open();
  const before = saved();
  const write = vi.spyOn(Storage.prototype, "setItem");
  const writes = () => write.mock.calls.filter(([key]) => key === "codestead.tutor-window").length;
  const heading = screen.getByText("Patch").closest("div")!;
  fireEvent.pointerDown(heading, { button: 0, clientX: 600, clientY: 100 });
  for (let step = 1; step <= 10; step += 1) fireEvent.pointerMove(window, { clientX: 600 - step * 10, clientY: 100 });
  expect(writes()).toBe(0);
  fireEvent.pointerUp(window, { clientX: 500, clientY: 100 });
  expect(writes()).toBe(1);
  expect(saved()).not.toBe(before);
});

it.each(["drag", "resize"])("stops following the pointer when the browser cancels a %s", async (kind) => {
  await launch();
  const panel = open();
  const target = kind === "drag" ? screen.getByText("Patch").closest("div")! : panel.querySelector('[data-dir="w"]')!;
  fireEvent.pointerDown(target, { button: 0, clientX: 600, clientY: 100 });
  fireEvent.pointerMove(window, { clientX: 560, clientY: 100 });
  fireEvent(window, new MouseEvent("pointercancel", { clientX: window.innerWidth }));
  const stopped = { left: panel.style.left, width: panel.style.width };
  fireEvent.pointerMove(window, { clientX: 400, clientY: 100 });
  expect({ left: panel.style.left, width: panel.style.width }).toEqual(stopped);
  expect(panel).toHaveAttribute("data-mode", "float");
  expect(JSON.parse(saved()!).rect.x).toBe(parseFloat(panel.style.left));
});

it("opens the chat on the first click after the browser cancels a bubble drag", async () => {
  await launch();
  const bubble = screen.getByRole("button", { name: "Open Patch" });
  fireEvent.pointerDown(bubble, { button: 0, clientX: 900, clientY: 600 });
  fireEvent.pointerMove(window, { clientX: 100, clientY: 300 });
  expect(bubble).toHaveAttribute("data-dragging", "true");
  fireEvent(window, new MouseEvent("pointercancel"));
  expect(bubble).not.toHaveAttribute("data-dragging");
  fireEvent.click(bubble);
  expect(screen.getByRole("dialog", { name: "Patch" })).toBeInTheDocument();
});
