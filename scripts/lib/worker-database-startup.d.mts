export function probeWorkerDatabase(timeoutMs: number): Promise<void>;

/** Wait only for initial connectivity. Runtime failures retain worker policy. */
export function waitForWorkerDatabase(input?: {
  probe?: (timeoutMs: number) => Promise<void>;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<unknown>;
}): Promise<void>;
