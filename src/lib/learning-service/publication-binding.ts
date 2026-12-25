import {
  isExamEligibleItem,
  parseAssessmentBank,
  type AssessmentBank,
  type DeterministicAssessmentItem,
} from "@/lib/content";

type JsonRecord = Readonly<Record<string, unknown>>;

function firstGapAnswers(item: Extract<DeterministicAssessmentItem, { kind: "fill-gap" }>) {
  return Object.fromEntries(
    item.gaps.map((gap) => [gap.id, item.answer.acceptedByGap[gap.id]?.[0] ?? ""]),
  );
}

function reviewedMisconceptions(item: DeterministicAssessmentItem): JsonRecord {
  return item.misconceptionMappings?.length
    ? { misconceptions: item.misconceptionMappings }
    : {};
}

/**
 * Build the runtime grader and learner-visible prompt from the immutable
 * reviewed item itself. The activity row contributes only the item id; its
 * mutable JSON can never replace reviewed wording, options, or answer keys.
 */
function canonicalSpecification(item: DeterministicAssessmentItem): JsonRecord {
  const base = {
    authoredItemId: item.id,
    itemKey: item.id,
    title: item.title,
    kind: item.kind,
    prompt: item.prompt,
    hints: item.hints,
    feedback: item.feedback,
    evidenceLevel: item.evidenceLevel,
  } as const;
  switch (item.kind) {
    case "mcq": {
      const multiple = item.answer.correctOptionIds.length > 1;
      return {
        ...base,
        options: item.options,
        multiple,
        grading: multiple
          ? { kind: "set", correctOptionIds: item.answer.correctOptionIds }
          : {
              kind: "choice",
              acceptedAnswers: item.answer.correctOptionIds,
              correctOptionIds: item.answer.correctOptionIds,
              ...reviewedMisconceptions(item),
            },
        solutionReveal: {
          answer: item.answer.correctOptionIds.join(", "),
          explanation: item.answer.explanation,
        },
      };
    }
    case "trace":
      return {
        ...base,
        artifact: item.artifact,
        grading: {
          kind: "exact",
          acceptedAnswers: item.answer.acceptedTraces,
          caseSensitive: item.answer.caseSensitive,
          ...reviewedMisconceptions(item),
        },
        solutionReveal: {
          answer: item.answer.acceptedTraces[0] ?? "",
          explanation: item.answer.explanation,
        },
      };
    case "fill-gap":
      return {
        ...base,
        template: item.template,
        gaps: item.gaps,
        grading: {
          kind: "gaps",
          acceptedByGap: item.answer.acceptedByGap,
          caseSensitive: item.answer.caseSensitive,
        },
        solutionReveal: {
          answer: JSON.stringify(firstGapAnswers(item)),
          explanation: item.answer.explanation,
        },
      };
    case "code":
      return {
        ...base,
        kind: "code-completion",
        starterCode: item.starterCode,
        language: item.runtime.language,
        grading: { kind: "runner" },
        solutionReveal: {
          answer: item.answer.referenceSolution,
          explanation: item.answer.explanation,
        },
      };
  }
}

/**
 * Parsed banks by their loaded content object. One bank holds the items of many
 * activities, and checking the whole bank again for each of them is slow. An
 * entry goes away with the content object it belongs to.
 */
const parsedBanks = new WeakMap<JsonRecord, AssessmentBank | null>();

function parsedBank(artifactContent: JsonRecord): AssessmentBank | null {
  const known = parsedBanks.get(artifactContent);
  if (known !== undefined) return known;
  let bank: AssessmentBank | null = null;
  try {
    bank = parseAssessmentBank(artifactContent, "runtime:reviewed-activity-bank");
  } catch {
    // A bank that does not match the schema has no reviewed items.
  }
  parsedBanks.set(artifactContent, bank);
  return bank;
}

export function reviewedAuthoredActivitySpecification(
  specification: JsonRecord,
  artifactContent: JsonRecord,
  expectedSkillId?: string,
): JsonRecord | null {
  const authoredItemId = specification.authoredItemId;
  if (typeof authoredItemId !== "string" || !authoredItemId.trim()) return null;
  const bank = parsedBank(artifactContent);
  const item = bank?.items.find((candidate) => candidate.id === authoredItemId);
  if (
    !bank
    || !item
    || !isExamEligibleItem(bank, item)
    || (expectedSkillId !== undefined && (
      bank.skillId !== expectedSkillId || item.skillId !== expectedSkillId
    ))
  ) return null;
  return canonicalSpecification(item);
}

/**
 * Binds a materialized learner activity to one immutable, independently
 * reviewed authored item. A beta lesson row alone is not publication evidence.
 */
export function isReviewedAuthoredActivity(
  specification: JsonRecord,
  artifactContent: JsonRecord,
  expectedSkillId?: string,
): boolean {
  return reviewedAuthoredActivitySpecification(
    specification,
    artifactContent,
    expectedSkillId,
  ) !== null;
}
