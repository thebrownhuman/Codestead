import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { CatalogSearch } from "../catalog-search";

const catalog = [
  { id: "python", title: "Python", skills: [{ id: "python.assignment", title: "Assignment" }] },
];

afterEach(() => vi.unstubAllGlobals());

it("filters courses and skills, supports keyboard links, and announces no matches", async () => {
  const user = userEvent.setup();
  const onNavigate = vi.fn();
  render(<CatalogSearch catalog={catalog} onNavigate={onNavigate} />);
  const input = screen.getByRole("searchbox", { name: "Search courses and skills" });
  await user.type(input, "  ASSIGNMENT ");
  expect(screen.getByRole("link", { name: /Assignment/ })).toHaveAttribute("href", "/courses/python/skills/python.assignment");
  expect(screen.queryByRole("link", { name: "Python · Python" })).not.toBeInTheDocument();
  await user.tab();
  expect(screen.getByRole("link")).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(onNavigate).toHaveBeenCalled();
  await user.clear(input);
  await user.type(input, "nothing-matches");
  expect(screen.getByRole("status")).toHaveTextContent("No courses or skills found");
  await user.keyboard("{Escape}");
  expect(input).toHaveValue("");
});

it.each(["ctrlKey", "metaKey"])("focuses search with %s+K", async (modifier) => {
  const onShortcut = vi.fn();
  render(<CatalogSearch catalog={catalog} onNavigate={() => {}} onShortcut={onShortcut} />);
  fireEvent.keyDown(window, { key: "k", [modifier]: true });
  expect(onShortcut).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.getByRole("searchbox")).toHaveFocus());
});

it.each(["ctrlKey", "metaKey"])("preserves %s+K in editors and other editable controls", async (modifier) => {
  const onShortcut = vi.fn();
  render(<>
    <CatalogSearch catalog={catalog} onNavigate={() => {}} onShortcut={onShortcut} />
    <div className="monaco-editor"><div data-testid="monaco-child" tabIndex={0} /></div>
    <textarea aria-label="Code" />
    <input aria-label="Other input" />
    <div contentEditable suppressContentEditableWarning><span data-testid="editable-child" tabIndex={0}>Edit</span></div>
  </>);
  for (const target of [screen.getByTestId("monaco-child"), screen.getByLabelText("Code"), screen.getByLabelText("Other input"), screen.getByTestId("editable-child")]) {
    target.focus();
    const event = new KeyboardEvent("keydown", { key: "k", [modifier]: true, bubbles: true, cancelable: true });
    fireEvent(target, event);
    await Promise.resolve();
    expect(event.defaultPrevented).toBe(false);
    expect(onShortcut).not.toHaveBeenCalled();
    expect(target).toHaveFocus();
  }
  const search = screen.getByRole("searchbox");
  search.focus();
  fireEvent.keyDown(search, { key: "k", [modifier]: true });
  expect(onShortcut).toHaveBeenCalledOnce();
  await waitFor(() => expect(search).toHaveFocus());
});

it("renders at most 20 matches and announces the full filtered count", async () => {
  const user = userEvent.setup();
  const many = Array.from({ length: 24 }, (_, index) => ({ id: `python.${index}`, title: `Skill ${index}` }));
  render(<CatalogSearch catalog={[{ id: "python", title: "Python", skills: many }, { id: "java", title: "Java", skills: [] }]} onNavigate={() => {}} />);
  await user.type(screen.getByRole("searchbox"), "python");
  expect(screen.getAllByRole("link")).toHaveLength(20);
  expect(screen.getByRole("status")).toHaveTextContent("Showing 20 of 25");
  expect(screen.getAllByRole("link")[19]).toHaveAttribute("href", "/courses/python/skills/python.18");
  await user.clear(screen.getByRole("searchbox"));
  await user.type(screen.getByRole("searchbox"), "java");
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(screen.getByRole("status")).toHaveTextContent("1 results");
});

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

it("asks for the course list once, when the search box is first used", async () => {
  const fetch = vi.fn().mockImplementation(async () => answer({ courses: catalog }));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(<CatalogSearch onNavigate={() => {}} />);
  expect(fetch).not.toHaveBeenCalled();
  await user.type(screen.getByRole("searchbox"), "assign");
  expect(await screen.findByRole("link", { name: /Assignment/ })).toHaveAttribute("href", "/courses/python/skills/python.assignment");
  await user.tab();
  await user.click(screen.getByRole("searchbox"));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith("/api/catalog", expect.objectContaining({ headers: { accept: "application/json" } }));
});

it("says that the list is loading instead of claiming there are no matches", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => { resolve = done; })));
  const user = userEvent.setup();
  render(<CatalogSearch onNavigate={() => {}} />);
  await user.type(screen.getByRole("searchbox"), "python");
  expect(screen.getByRole("status")).toHaveTextContent("Loading courses and skills");
  resolve(answer({ courses: catalog }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("2 results"));
});

it.each([
  ["an error answer", () => Promise.resolve(answer({ error: "Authentication required." }, 401))],
  ["an unreadable answer", () => Promise.resolve(answer({ courses: "no" }))],
  ["a lost connection", () => Promise.reject(new TypeError("offline"))],
])("offers another try after %s", async (_name, first) => {
  const fetch = vi.fn().mockImplementationOnce(first).mockImplementationOnce(async () => answer({ courses: catalog }));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(<CatalogSearch onNavigate={() => {}} />);
  await user.type(screen.getByRole("searchbox"), "python");
  expect(await screen.findByText("Search is not available right now.")).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("2 results"));
  expect(fetch).toHaveBeenCalledTimes(2);
});
