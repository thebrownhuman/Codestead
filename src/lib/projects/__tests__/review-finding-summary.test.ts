import { describe, expect, it } from "vitest";

import { summarizeReviewFindings } from "../review-finding-summary";

const finding = (overrides: Record<string, unknown> = {}) => ({
  origin: "deterministic_static",
  category: "testing",
  message: "Add repeatable checks.",
  ...overrides,
});

describe("project review finding summary", () => {
  it("keeps the label, message and place of the first five findings", () => {
    const summary = summarizeReviewFindings(Array.from({ length: 7 }, (_, index) =>
      finding({ path: `src/${index}.ts`, line: index, evidence: "private source text" })));
    expect(summary).toHaveLength(5);
    expect(summary[0]).toEqual({ category: "Testing", message: "Add repeatable checks.", path: "src/0.ts", line: null });
    expect(summary[4]).toEqual({ category: "Testing", message: "Add repeatable checks.", path: "src/4.ts", line: 4 });
  });

  it("leaves out findings from another source, of an unknown kind or without a message", () => {
    expect(summarizeReviewFindings([
      finding({ origin: "model" }),
      finding({ category: "toString" }),
      finding({ message: 7 }),
      {},
    ])).toEqual([]);
  });

  it("bounds long text", () => {
    const [summary] = summarizeReviewFindings([finding({ message: "m".repeat(900), path: "p".repeat(900) })]);
    expect(summary?.message).toHaveLength(500);
    expect(summary?.path).toHaveLength(300);
  });
});
