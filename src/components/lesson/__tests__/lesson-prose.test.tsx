import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const markdownRenders = vi.hoisted(() => vi.fn());
vi.mock("react-markdown", async (original) => {
  const actual = await original<typeof import("react-markdown")>();
  return {
    ...actual,
    default: (props: Parameters<typeof actual.default>[0]) => {
      markdownRenders(props.children);
      return actual.default(props);
    },
  };
});

import { LessonInline, LessonProse } from "../lesson-prose";

const predict = (question: string) => `\`\`\`predict\n${JSON.stringify({
  question, options: ["One", "Two"], answer: 1, why: "Because.",
})}\n\`\`\``;

beforeEach(() => markdownRenders.mockClear());

function Page({ typed, prose, inline }: { typed: string; prose: string; inline: string }) {
  return <div><output>{typed}</output><LessonProse>{prose}</LessonProse><LessonInline>{inline}</LessonInline></div>;
}

describe("lesson prose", () => {
  it("does not parse the same Markdown again when something else on the page changes", () => {
    const view = render(<Page inline="Use `x`." prose="Some **bold** text." typed="" />);
    expect(markdownRenders).toHaveBeenCalledTimes(2);
    view.rerender(<Page inline="Use `x`." prose="Some **bold** text." typed="a" />);
    expect(markdownRenders).toHaveBeenCalledTimes(2);
    view.rerender(<Page inline="Use `x`." prose="Other text." typed="a" />);
    expect(markdownRenders).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Other text.")).toBeInTheDocument();
  });

  it("starts a new prediction unanswered when the text moves on to another question", async () => {
    const view = render(<LessonProse>{predict("First question?")}</LessonProse>);
    await userEvent.click(screen.getByRole("button", { name: "Two" }));
    expect(screen.getByText("Nailed it.")).toBeInTheDocument();
    view.rerender(<LessonProse>{predict("Second question?")}</LessonProse>);
    expect(screen.getByText("Second question?")).toBeInTheDocument();
    expect(screen.queryByText("Nailed it.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Two" })).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps an answered prediction when the text around it changes", async () => {
    const view = render(<LessonProse>{`Intro.\n\n${predict("First question?")}`}</LessonProse>);
    await userEvent.click(screen.getByRole("button", { name: "Two" }));
    view.rerender(<LessonProse>{`Other intro.\n\n${predict("First question?")}`}</LessonProse>);
    expect(screen.getByText("Other intro.")).toBeInTheDocument();
    expect(screen.getByText("Nailed it.")).toBeInTheDocument();
  });

  it("opens lesson links in a new tab without leaking the opener", () => {
    render(<><LessonProse>{"[Docs](https://example.com/a)"}</LessonProse><LessonInline>{"[More](https://example.com/b)"}</LessonInline></>);
    for (const name of ["Docs", "More"]) {
      expect(screen.getByRole("link", { name })).toHaveAttribute("rel", "noreferrer noopener");
      expect(screen.getByRole("link", { name })).toHaveAttribute("target", "_blank");
    }
  });
});
