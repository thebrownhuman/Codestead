import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AdminLearningRequestQueue } from "../learning-request-queue";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("administrator learning request queue refresh", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows an error instead of an unhandled rejection when Refresh fails", async () => {
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      reads += 1;
      return reads > 1 ? json({ error: "Requests refresh unavailable." }, 503) : json({ requests: [] });
    }));
    const user = userEvent.setup();
    render(<AdminLearningRequestQueue />);
    await user.click(await screen.findByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/unavailable/i);
  });

  it("retries the initial load without an unhandled rejection when the retry also fails", async () => {
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      reads += 1;
      return json({ error: `Requests unavailable ${reads}.` }, 503);
    }));
    const user = userEvent.setup();
    render(<AdminLearningRequestQueue />);
    await screen.findByText("Requests unavailable 1.");
    await user.click(screen.getByRole("button", { name: /retry|try again/i }));
    await waitFor(() => expect(reads).toBe(2));
    expect(await screen.findByText("Requests unavailable 2.")).toBeInTheDocument();
  });
});
