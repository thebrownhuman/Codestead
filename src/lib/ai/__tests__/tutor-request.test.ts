import { describe, expect, it } from "vitest";

import { isFinalTutorAnswer } from "../tutor-request";

describe("final answer to a tutor request", () => {
  it.each([
    ["an answer", { content: "A variable is a name." }, true],
    ["a stored failure", { error: "Codestead is unavailable right now.", degraded: true }, true],
    ["a result that will never be known", { error: "Unavailable.", code: "PROVIDER_OPERATION_INDETERMINATE" }, true],
    ["a request that is still running", { error: "Still in progress.", code: "IDEMPOTENCY_WAIT_TIMEOUT" }, false],
    ["a result that could not be read back", { error: "Receipt unavailable.", code: "IDEMPOTENCY_RECEIPT_UNAVAILABLE" }, false],
    ["a proxy page", {}, false],
  ])("recognizes %s", (_label, body, final) => {
    expect(isFinalTutorAnswer(body)).toBe(final);
  });
});
