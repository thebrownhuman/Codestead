import path from "node:path";

import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ContentRepository } from "@/lib/content";
import { AuthoredLessonCard, Visualizer } from "../lesson-workspace";

describe("authored lesson rendering", () => {
  it("renders topic-specific prose, provenance, examples, transfer, and text alternatives", async () => {
    const lesson = await new ContentRepository({ contentRoot: path.resolve(process.cwd(), "content") })
      .getAuthoredLesson("pf.computing.program");
    expect(lesson).toBeDefined();
    const { container } = render(<AuthoredLessonCard lesson={lesson!} />);

    expect(screen.getByRole("heading", { name: "Program, source code, and algorithm" })).toBeInTheDocument();
    expect(screen.getByText(/AI-assisted draft/i)).toBeInTheDocument();
    expect(screen.getByText(/No human editorial review yet/i)).toBeInTheDocument();
    // The long reference is only built once the learner opens it, and then stays.
    expect(screen.queryByRole("heading", { name: "Worked examples" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Source provenance" })).not.toBeInTheDocument();
    const summary = screen.getByText("Open the complete reading reference");
    await userEvent.click(summary);
    expect(await screen.findByRole("heading", { name: "Worked examples" })).toBeInTheDocument();
    expect(screen.getByText("Finding the top score")).toBeInTheDocument();
    expect(screen.getByText("The file that wouldn't run")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Trace and text alternative" })).toBeInTheDocument();
    expect(screen.getByText("Far transfer")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Source provenance" })).toBeInTheDocument();
    await userEvent.click(summary);
    expect(container.querySelector("#reference-worked-examples")).not.toBeNull();
    const ids = Array.from(container.querySelectorAll<HTMLElement>("[id]"), (element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("builds the reference when it was opened before the page became interactive", async () => {
    const lesson = await new ContentRepository({ contentRoot: path.resolve(process.cwd(), "content") })
      .getAuthoredLesson("pf.computing.program");
    const container = document.createElement("div");
    document.body.append(container);
    container.innerHTML = renderToString(<AuthoredLessonCard lesson={lesson!} />);
    expect(container.querySelector("#reference-worked-examples")).toBeNull();
    const disclosure = Array.from(container.querySelectorAll("details"))
      .find((element) => element.querySelector("summary")?.textContent === "Open the complete reading reference")!;
    disclosure.open = true;
    render(<AuthoredLessonCard lesson={lesson!} />, { container, hydrate: true });
    expect(await screen.findByRole("heading", { name: "Worked examples" })).toBeInTheDocument();
  });

  it("drives the visualizer from the authored topic trace instead of a generic loop", async () => {
    const lesson = await new ContentRepository({ contentRoot: path.resolve(process.cwd(), "content") })
      .getAuthoredLesson("pf.computing.program");
    expect(lesson).toBeDefined();
    render(<Visualizer trace={lesson!.trace} />);
    expect(screen.getByText("Topic trace visualizer")).toBeInTheDocument();
    expect(screen.getByText(lesson!.trace.artifact[0]!)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`Step 1: ${lesson!.trace.steps[0]!.focus}`, "i"))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next visualizer step" }));
    expect(screen.getByText(new RegExp(`Step 2: ${lesson!.trace.steps[1]!.focus}`, "i"))).toBeInTheDocument();
    for (const [name, value] of Object.entries(lesson!.trace.steps[1]!.state)) {
      expect(screen.getByText(name)).toBeInTheDocument();
      expect(screen.getAllByText(value).length).toBeGreaterThan(0);
    }
  });
});
