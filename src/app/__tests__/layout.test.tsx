import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-nonce": "nonce" }) }));

import RootLayout from "../layout";

afterEach(() => vi.unstubAllEnvs());

describe("root layout error-monitoring flag", () => {
  it.each([
    [undefined, undefined],
    ["", undefined],
    ["not a dsn", undefined],
    ["https://browser-key@errors.example.test/7", "on"],
  ])("tells the browser whether to ask for monitoring (%j)", async (dsn, expected) => {
    vi.stubEnv("SENTRY_BROWSER_DSN", dsn);
    const layout = await RootLayout({ children: null });
    expect(layout.props["data-error-monitoring"]).toBe(expected);
    // The page may say that monitoring is on, never where it reports to.
    expect(JSON.stringify(layout)).not.toContain("errors.example.test");
  });
});
