/** The tutor tries its providers one after another; all tries together end after this. */
export const TUTOR_ROUTING_BUDGET_MS = 60_000;

/**
 * How long the browser waits for the tutor. Longer than the server tries, so an
 * answer that was paid for is also shown, and shorter than the 100 seconds after
 * which the proxy in front of the server closes the request.
 */
export const TUTOR_REQUEST_TIMEOUT_MS = 70_000;

/**
 * Whether the server gave its final answer to a tutor request. It stores that
 * answer and repeats it for the same request ID, failures too, so trying again
 * needs a new ID. After a lost connection, a proxy page or a lost result the
 * first request may still have worked: there the same ID picks that result up
 * instead of paying for another one.
 */
export function isFinalTutorAnswer(body: { error?: unknown; content?: unknown; code?: unknown }): boolean {
  if (body.code === "IDEMPOTENCY_WAIT_TIMEOUT" || body.code === "IDEMPOTENCY_RECEIPT_UNAVAILABLE") return false;
  return typeof body.error === "string" || typeof body.content === "string";
}
