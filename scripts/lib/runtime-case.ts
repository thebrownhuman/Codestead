/** Docker and the runner harness both exit with this when they could not run the program. */
const NOT_RUN = 125;
const MAX_PRINTED_CASES = 20;
const MAX_REASON_LENGTH = 600;

/**
 * Runs one curriculum case in its container. On a busy host a container
 * sometimes hangs, or the program is never started. Neither says anything about
 * the case, so it runs once more. Every other result,
 * wrong output included, is final.
 */
export async function runRuntimeCase<Result extends { readonly code: number | null; readonly timedOut: boolean }>(
  label: string,
  run: () => Promise<Result>,
): Promise<Result> {
  const first = await run();
  if (!first.timedOut && first.code !== NOT_RUN) return first;
  const reason = first.timedOut ? "the container did not finish in time" : "the program could not be started";
  console.warn(`${label}: ${reason}; running this case once more.`);
  return run();
}

interface CaseOutcome {
  readonly itemId: string;
  readonly testId?: string;
  readonly status: "passed" | "failed";
  readonly failure?: string;
}

/**
 * Prints the failed cases and returns them. Failed cases also make the evidence
 * differ, and that error alone would only ask for the evidence to be regenerated.
 */
export function reportFailedCases<Outcome extends CaseOutcome>(results: readonly Outcome[]): Outcome[] {
  const failures = results.filter((result) => result.status === "failed");
  if (failures.length === 0) return failures;
  const lines = failures.slice(0, MAX_PRINTED_CASES).map(({ itemId, testId, failure }) =>
    `  ${[itemId, testId].filter(Boolean).join(" ")}: ${(failure ?? "no reason given").slice(0, MAX_REASON_LENGTH)}`);
  if (failures.length > lines.length) lines.push(`  and ${failures.length - lines.length} more`);
  console.error([
    `${failures.length} of ${results.length} cases failed. Fix them before you regenerate the evidence:`,
    ...lines,
  ].join("\n"));
  return failures;
}
