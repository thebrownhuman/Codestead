import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { CourseCatalog, type CourseSummary } from "../course-catalog";

function course(id: string, title: string): CourseSummary {
  return { id, title, summary: `${title} summary`, status: "beta", level: "beginner", modules: 2, skills: 9 };
}

const courses = [
  course("python", "Python"),
  course("react", "React"),
  course("dsa", "Data structures and algorithms"),
  course("git-tooling", "Git and tooling"),
];

describe("CourseCatalog filters", () => {
  it("filters immediately, exposes the selected state, and restores all tracks", async () => {
    const user = userEvent.setup();
    render(<CourseCatalog courses={courses} />);

    const all = screen.getByRole("button", { name: "All tracks" });
    const languages = screen.getByRole("button", { name: "Languages" });
    expect(all).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("4 tracks")).toBeInTheDocument();

    await user.click(languages);
    expect(languages).toHaveAttribute("aria-pressed", "true");
    expect(all).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("heading", { name: "Python" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "React" })).not.toBeInTheDocument();
    expect(screen.getByText("1 track")).toBeInTheDocument();

    await user.click(all);
    expect(screen.getByRole("heading", { name: "React" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Git and tooling" })).toBeInTheDocument();
  });
});
