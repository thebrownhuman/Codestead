const BUSY_PAUSE_MS = 500;
const STOP_SIGNALS = ["SIGTERM", "SIGINT"] as const;

type SignalSource = Readonly<{
  once: (signal: (typeof STOP_SIGNALS)[number], listener: () => void) => unknown;
  off: (signal: (typeof STOP_SIGNALS)[number], listener: () => void) => unknown;
}>;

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
