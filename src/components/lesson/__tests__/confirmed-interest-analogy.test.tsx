import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfirmedInterestAnalogy } from "../confirmed-interest-analogy";

const errorPage = (status: number) => new Response("<html>Bad Gateway</html>", { status });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const interests = { profile: { analogyFrequency: "often", analogyInterests: [{ label: "Chess", confirmed: true }] } };

async function apply(...answers: Response[]) {
  const fetcher = vi.fn();
  for (const answer of answers) fetcher.mockResolvedValueOnce(answer);
  vi.stubGlobal("fetch", fetcher);
  render(<ConfirmedInterestAnalogy courseId="python" skillId="python.variables" />);
  await userEvent.click(screen.getByRole("button", { name: "Use my confirmed interests" }));
  return fetcher;
}

afterEach(() => vi.unstubAllGlobals());

describe("analogy from confirmed interests", () => {
  it.each([502, 200])("says the interests could not be loaded when the answer is a web page (status %i)", async (status) => {
    const fetcher = await apply(errorPage(status));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Your interests could not be loaded\.$/);
    expect(screen.queryByText(/No confirmed interests/)).not.toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("says the analogy could not be applied when the tutor's answer is a web page", async () => {
    await apply(json(interests), errorPage(502));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^The analogy could not be applied\.$/);
    expect(screen.getByRole("button", { name: "Use my confirmed interests" })).toBeEnabled();
  });

  it("shows the analogy", async () => {
    await apply(json(interests), json({ content: "A variable is like a square on the board." }));
    expect(await screen.findByText("A variable is like a square on the board.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
