const FINDING_CATEGORY_LABELS = {
  "likely-bug": "Likely bug",
  security: "Security",
  testing: "Testing",
  documentation: "Documentation",
  maintainability: "Maintainability",
} as const;

export type ReviewFindingSummary = Readonly<{
  category: string;
  message: string;
  path: string | null;
  line: number | null;
}>;

/** The first five rule-based findings, cut down to what a project card shows. */
export function summarizeReviewFindings(
  findings: ReadonlyArray<Readonly<Record<string, unknown>>>,
): ReviewFindingSummary[] {
  return findings.flatMap((finding) => {
    const category = typeof finding.category === "string" && Object.hasOwn(FINDING_CATEGORY_LABELS, finding.category)
      ? finding.category as keyof typeof FINDING_CATEGORY_LABELS
      : null;
    if (finding.origin !== "deterministic_static" || !category || typeof finding.message !== "string") return [];
    return [{
      category: FINDING_CATEGORY_LABELS[category],
      message: finding.message.slice(0, 500),
      path: typeof finding.path === "string" ? finding.path.slice(0, 300) : null,
      line: Number.isSafeInteger(finding.line) && Number(finding.line) > 0 ? Number(finding.line) : null,
    }];
  }).slice(0, 5);
}
