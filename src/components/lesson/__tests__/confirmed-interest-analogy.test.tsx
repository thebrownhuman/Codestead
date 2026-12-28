import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TUTOR_REQUEST_TIMEOUT_MS } from "@/lib/ai/tutor-request";
import { ConfirmedInterestAnalogy } from "../confirmed-interest-analogy";

const errorPage = (status: number) => new Response("<html>Bad Gateway</html>", { status });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const interests = { profile: { analogyFrequency: "often", analogyInterests: [{ label: "Chess", confirmed: true }] } };

async function apply(...answers: Response[]) {
  const fetcher = vi.fn();
  for (const answer of answers) fetcher.mockResolvedValueOnce(answer);
  vi.stubGlobal("fetch", fetcher);
  render(<ConfirmedInterestAnalogy courseId="python" skillId="python.variables" />);
  await userEvent.click(screen.getByRole("button", { name: "Use my confirmed interests" }));
  return fetcher;
}

/** Request IDs sent to the tutor, in order. */
const sentIds = (fetcher: ReturnType<typeof vi.fn>) => fetcher.mock.calls
  .filter(([url]) => url === "/api/ai/tutor").map(([, init]) => JSON.parse(String(init.body)).requestId as string);

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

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

  // The server stores its answer under the request ID and repeats it, failures too.
  it.each<[string, Response]>([
    ["an outage", json({ error: "Codestead is unavailable right now.", degraded: true }, 503)],
    ["an earlier request that ended without a known result", json({ error: "Codestead is unavailable right now.", code: "PROVIDER_OPERATION_INDETERMINATE", degraded: true }, 503)],
    ["a request limit", json({ error: "Too many requests.", code: "RATE_LIMITED" }, 429)],
    ["an empty answer", json({ content: " " })],
  ])("asks again with a new request after %s", async (_label, failure) => {
    const fetcher = await apply(json(interests), failure, json(interests), json({ content: "A second try." }));
    await screen.findByRole("alert");
    await userEvent.click(screen.getByRole("button", { name: "Use my confirmed interests" }));
    expect(await screen.findByText("A second try.")).toBeInTheDocument();
    const ids = sentIds(fetcher);
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
  });

  it.each<[string, Response]>([
    ["a proxy page", errorPage(502)],
    ["a request that is still running", json({ error: "The original provider operation is still in progress.", code: "IDEMPOTENCY_WAIT_TIMEOUT", retryable: true }, 503)],
    ["a result the server could not read back", json({ error: "The provider-operation receipt disappeared before completion.", code: "IDEMPOTENCY_RECEIPT_UNAVAILABLE" }, 503)],
  ])("picks up the same request after %s, so it is not paid for twice", async (_label, failure) => {
    const fetcher = await apply(json(interests), failure, json(interests), json({ content: "The first answer." }));
    await screen.findByRole("alert");
    await userEvent.click(screen.getByRole("button", { name: "Use my confirmed interests" }));
    expect(await screen.findByText("The first answer.")).toBeInTheDocument();
    const ids = sentIds(fetcher);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  });

  it("waits longer than the server tries, then picks up the same request", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn((url: string, init?: RequestInit) => url === "/api/ai/tutor"
      ? new Promise<Response>((_resolve, reject) => { init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))); })
      : Promise.resolve(json(interests)));
    vi.stubGlobal("fetch", fetcher);
    render(<ConfirmedInterestAnalogy courseId="python" skillId="python.variables" />);
    const button = screen.getByRole("button", { name: "Use my confirmed interests" });
    fireEvent.click(button);
    await act(async () => { await vi.advanceTimersByTimeAsync(TUTOR_REQUEST_TIMEOUT_MS - 1); });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole("alert")).toHaveTextContent("The analogy request timed out. Please retry.");
    fireEvent.click(button);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const ids = sentIds(fetcher);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  });
});
