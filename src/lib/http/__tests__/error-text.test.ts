import { describe, expect, it } from "vitest";

import { errorText } from "../error-text";

const FALLBACK = "The list could not be loaded. Try again.";

describe("error text for a person", () => {
  it("explains a code the server is known to send", () => {
    expect(errorText(new Error("ADMIN_REQUIRED"), FALLBACK)).toBe("Only an administrator can do this.");
  });

  it("explains the codes for a repeated or badly filled request", () => {
    expect(errorText(new Error("INVALID_INPUT"), FALLBACK)).toBe(errorText(new Error("INVALID_REQUEST"), FALLBACK));
    expect(errorText(new Error("IDEMPOTENCY_MISMATCH"), FALLBACK)).toMatch(/already sent with other values/u);
    expect(errorText(new Error("REQUEST_ORIGIN_REJECTED"), FALLBACK)).toMatch(/Codestead's own address/u);
  });

  it("lets a screen explain its own codes, also ones that have a general text", () => {
    const texts = { NOT_FOUND: "This certificate does not exist.", SLUG_TAKEN: "Choose another slug." };
    expect(errorText(new Error("NOT_FOUND"), FALLBACK, texts)).toBe("This certificate does not exist.");
    expect(errorText(new Error("SLUG_TAKEN"), FALLBACK, texts)).toBe("Choose another slug.");
  });

  it("never shows a code nobody wrote a text for", () => {
    expect(errorText(new Error("SOMETHING_NEW_HAPPENED"), FALLBACK)).toBe(FALLBACK);
    expect(errorText(new Error("FORBIDDEN"), FALLBACK)).toBe(FALLBACK);
  });

  it("keeps a sentence as it is", () => {
    expect(errorText(new Error("Too many requests. Wait a minute."), FALLBACK)).toBe("Too many requests. Wait a minute.");
  });

  it.each([
    ["the browser's own text for a lost connection", new TypeError("Failed to fetch")],
    ["the browser's own text for a request that took too long", new DOMException("signal timed out", "TimeoutError")],
    ["the browser's own text for a web page in place of an answer", new SyntaxError("Unexpected token '<'")],
    ["no text", new Error()],
    ["blank text", new Error("  ")],
    ["something that is not an error", "VERSION_CONFLICT"],
  ])("uses the screen's own sentence for %s", (_label, cause) => {
    expect(errorText(cause, FALLBACK)).toBe(FALLBACK);
  });
});
