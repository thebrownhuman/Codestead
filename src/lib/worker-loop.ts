const BUSY_PAUSE_MS = 500;
const STOP_SIGNALS = ["SIGTERM", "SIGINT"] as const;

type SignalSource = Readonly<{
  once: (signal: (typeof STOP_SIGNALS)[number], listener: () => void) => unknown;
  off: (signal: (typeof STOP_SIGNALS)[number], listener: () => void) => unknown;
}>;

function countedAnything(value: unknown): boolean {
  if (typeof value === "number") return value !== 0;
  return typeof value === "object" && value !== null && Object.values(value).some(countedAnything);
}

/**
 * Logs one poll's result. An idle worker finds nothing several times a minute,
 * so a poll whose counts are all zero stays silent unless `always` is set.
 * `details` are added to the line but do not count as work.
 */
export function logWorkerBatch(
  event: string,
  counts: object,
  options: Readonly<{ always?: boolean; details?: object }> = {},
) {
  if (options.always || countedAnything(counts)) {
    console.info(JSON.stringify({ event, ...counts, ...options.details }));
  }
}

/**
 * Runs a polling worker until it is told to stop. SIGTERM or SIGINT lets the
 * current batch finish and ends the idle sleep early, so the caller can close
 * its pool instead of being killed while it holds leases. A second signal gets
 * the default behaviour and ends the process at once.
 */
export async function runWorkerLoop(options: Readonly<{
  once: boolean;
  pollMs: number;
  runBatch: () => Promise<Readonly<{ processed: number }>>;
  signals?: SignalSource;
}>): Promise<void> {
  const signals = options.signals ?? process;
  let stopping = false;
  let wake: (() => void) | undefined;
  const stop = () => {
    stopping = true;
    for (const signal of STOP_SIGNALS) signals.off(signal, stop);
    wake?.();
  };
  for (const signal of STOP_SIGNALS) signals.once(signal, stop);

  try {
    while (!stopping) {
      const { processed } = await options.runBatch();
      if (options.once || stopping) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, processed ? BUSY_PAUSE_MS : options.pollMs);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  } finally {
    for (const signal of STOP_SIGNALS) signals.off(signal, stop);
  }
}
