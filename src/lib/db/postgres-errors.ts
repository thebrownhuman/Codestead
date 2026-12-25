export function hasPostgresErrorCode(error: unknown, code: string): boolean {
  const seen = new Set<object>();
  let current = error;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    const candidate = current as { readonly code?: unknown; readonly cause?: unknown };
    if (candidate.code === code) return true;
    current = candidate.cause;
  }
  return false;
}

/**
 * Runs a transaction again when it failed only because another one ran at the
 * same time. A strict snapshot is taken by the first statement, so a transaction
 * that starts by waiting for a lock can wake up with data that is out of date.
 */
export async function retryOnConflict<T>(
  run: () => Promise<T>,
  codes: readonly string[] = ["40001"],
): Promise<T> {
  for (let retriesLeft = 2; ; retriesLeft -= 1) {
    try {
      return await run();
    } catch (error) {
      if (retriesLeft === 0 || !codes.some((code) => hasPostgresErrorCode(error, code))) throw error;
    }
  }
}
