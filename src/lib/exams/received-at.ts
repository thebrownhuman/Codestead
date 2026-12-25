export function serverClockOffsetMs(serverNowIso: string, receivedAtMs: number): number {
  const serverNowMs = Date.parse(serverNowIso);
  if (!Number.isFinite(serverNowMs) || !Number.isFinite(receivedAtMs)) {
    throw new RangeError("server and client clock values must be valid");
  }
  return serverNowMs - receivedAtMs;
}

export function remainingExamSeconds(
  deadlineIso: string,
  clientNowMs: number,
  serverOffsetMs: number,
): number {
  const deadlineMs = Date.parse(deadlineIso);
  if (!Number.isFinite(deadlineMs) || !Number.isFinite(clientNowMs) || !Number.isFinite(serverOffsetMs)) {
    throw new RangeError("deadline and clock values must be valid");
  }
  return Math.max(0, Math.ceil((deadlineMs - (clientNowMs + serverOffsetMs)) / 1_000));
}

/**
 * Browser time at which each exam view arrived from the server. The deadline
 * clock offset must be measured at arrival: computing it later (at component
 * mount, after IndexedDB and hydration) makes the timer show extra time.
 */
const receivedAt = new WeakMap<object, number>();

export function stampExamReceivedAt(view: object, receivedAtMs: number): void {
  if (!receivedAt.has(view)) receivedAt.set(view, receivedAtMs);
}

export function examClockOffsetMs(view: { readonly serverNow: string }, fallbackMs: number): number {
  return serverClockOffsetMs(view.serverNow, receivedAt.get(view) ?? fallbackMs);
}
