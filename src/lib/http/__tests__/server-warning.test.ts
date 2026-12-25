import { describe, expect, it } from "vitest";

import { serverWarning } from "../server-warning";

describe("server warning", () => {
  it("adds the server's note after a success message", () => {
    expect(`Saved.${serverWarning({ ok: true, warning: "The audit entry could not be saved." })}`)
      .toBe("Saved. The audit entry could not be saved.");
  });

  it.each([null, undefined, "text", {}, { warning: "" }, { warning: 7 }])("adds nothing for %j", (body) => {
    expect(serverWarning(body)).toBe("");
  });
});
