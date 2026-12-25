import { describe, expect, it } from "vitest";

import { readJsonBody } from "../json-body";

describe("readJsonBody", () => {
  it("returns the parsed object", async () => {
    await expect(readJsonBody(new Response('{"error":"DENIED"}', { status: 403 }))).resolves.toEqual({ error: "DENIED" });
  });

  it.each([
    ["an HTML error page", "<html><body>502 Bad Gateway</body></html>"],
    ["an empty body", ""],
    ["a cut-off body", '{"items":['],
    ["a bare string", '"ok"'],
    ["null", "null"],
    ["a list", "[]"],
  ])("returns null for %s", async (_label, body) => {
    await expect(readJsonBody(new Response(body))).resolves.toBeNull();
  });

  it("keeps an aborted read apart from a bad answer", async () => {
    const aborted = new DOMException("The operation was aborted.", "AbortError");
    const response = { json: () => Promise.reject(aborted) } as unknown as Response;
    await expect(readJsonBody(response)).rejects.toBe(aborted);
  });
});
