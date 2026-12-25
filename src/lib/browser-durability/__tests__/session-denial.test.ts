import { describe, expect, it } from "vitest";

import { isSessionDenial, SESSION_DENIAL_HEADER, SESSION_DENIAL_VALUE } from "../session-denial";

describe("isSessionDenial", () => {
  it("treats every 401 as the end of the session", () => {
    expect(isSessionDenial(new Response(null, { status: 401 }))).toBe(true);
  });

  it("treats a 403 as the end of the session only when the server says so", () => {
    expect(isSessionDenial(new Response(null, {
      status: 403,
      headers: { [SESSION_DENIAL_HEADER]: SESSION_DENIAL_VALUE },
    }))).toBe(true);
    expect(isSessionDenial(new Response("<html>Forbidden</html>", { status: 403 }))).toBe(false);
    expect(isSessionDenial(new Response(null, {
      status: 403,
      headers: { [SESSION_DENIAL_HEADER]: "other" },
    }))).toBe(false);
  });

  it("ignores the header on any other status", () => {
    for (const status of [200, 404, 423, 500]) {
      expect(isSessionDenial(new Response(null, {
        status,
        headers: { [SESSION_DENIAL_HEADER]: SESSION_DENIAL_VALUE },
      }))).toBe(false);
    }
  });
});
