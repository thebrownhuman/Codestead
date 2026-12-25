import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AdminModuleProjects } from "@/components/projects/admin-module-projects";

import { AdminAssessmentCorrections } from "../admin-assessment-corrections";
import { AdminCareerGuidance } from "../admin-career-guidance";
import { AdminProjectReviewCorrections } from "../admin-project-review-corrections";

const unhandled: unknown[] = [];
const record = (reason: unknown) => { unhandled.push(reason); };

beforeEach(() => { unhandled.length = 0; process.on("unhandledRejection", record); });
afterEach(() => { process.off("unhandledRejection", record); cleanup(); vi.unstubAllGlobals(); });

describe("an administrator's Refresh button when the list cannot be read", () => {
  it.each<[string, ReactElement, unknown]>([
    ["assessment corrections", <AdminAssessmentCorrections key="a" />, { corrections: [] }],
    ["project review corrections", <AdminProjectReviewCorrections key="p" />, { corrections: [] }],
    ["module projects", <AdminModuleProjects key="m" />, { templates: [] }],
    ["career guidance", <AdminCareerGuidance key="c" />, { cards: [], courses: [] }],
  ])("shows the reason for %s and clears it once a refresh works", async (_label, element, answer) => {
    let failing = false;
    vi.stubGlobal("fetch", vi.fn(async () => (failing
      ? Response.json({ error: "Database is restarting." }, { status: 503 })
      : Response.json(answer))));
    const user = userEvent.setup();
    render(element);
    const refresh = await screen.findByRole("button", { name: /refresh/iu });

    failing = true;
    await user.click(refresh);
    expect(await screen.findByRole("alert")).toHaveTextContent("Database is restarting.");

    failing = false;
    await user.click(refresh);
    await vi.waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(unhandled).toEqual([]);
  });
});
