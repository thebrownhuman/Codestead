import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AdminModuleProjects } from "../admin-module-projects";

const template = {
  id: "10000000-0000-4000-8000-000000000001",
  courseTitle: "Python",
  courseVersion: "1.0.0",
  courseStage: "beta",
  moduleId: "variables",
  title: "Build a tiny pantry tracker",
  stage: "draft",
  contentHash: "a".repeat(64),
  rowVersion: 1,
  reviewedAt: null,
  publishedAt: null,
};

afterEach(() => vi.unstubAllGlobals());

describe("administrator module projects", () => {
  it.each([
    ["PUBLICATION_GATE_FAILED", "The course version behind this project is not ready: every part must be approved, checked and published first."],
    ["INVALID_TRANSITION", "This project cannot move to that stage from where it is now. Refresh to see its current stage."],
    ["VERSION_CONFLICT", "This changed since you opened it. Refresh before you try again."],
  ])("explains %s when a decision is refused", async (code, sentence) => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/security/fresh-mfa") return Response.json({ ok: true });
      if (url.endsWith("/decision")) return Response.json({ error: code }, { status: 409 });
      return Response.json({ templates: [template] });
    }));

    render(<AdminModuleProjects />);
    const approve = await screen.findByRole("button", { name: "Approve beta" });
    fireEvent.change(screen.getByLabelText("Module project authenticator code"), { target: { value: "123456" } });
    fireEvent.change(screen.getByLabelText("Recorded editorial reason"), { target: { value: "Inspected the brief and every check." } });
    fireEvent.click(approve);

    expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
  });
});
