// Kept apart from the zod contracts so the review screen can list the
// dimensions without downloading the schema library.
export const REVIEW_DIMENSIONS = [
  "technical",
  "source",
  "pedagogy",
  "accessibility",
  "security",
  "answerOracle",
  "exampleExecution",
] as const;
