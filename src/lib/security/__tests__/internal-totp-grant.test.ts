import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ db: {}, pool: {} }));

import { consumeInternalTotpGrant, withInternalTotpGrant } from "../session-takeover";

describe("one-time grant for the takeover's own code check", () => {
  it("can be used once while the check runs", async () => {
    await expect(withInternalTotpGrant(async (grant) => [
      consumeInternalTotpGrant(grant), consumeInternalTotpGrant(grant),
    ])).resolves.toEqual([true, false]);
  });

  it("is gone when the check ends or fails before using it", async () => {
    let kept = "";
    await withInternalTotpGrant(async (grant) => { kept = grant; });
    expect(consumeInternalTotpGrant(kept)).toBe(false);
    await expect(withInternalTotpGrant(async (grant) => { kept = grant; throw new Error("refused earlier"); }))
      .rejects.toThrow("refused earlier");
    expect(consumeInternalTotpGrant(kept)).toBe(false);
    expect(consumeInternalTotpGrant(null)).toBe(false);
  });
});
