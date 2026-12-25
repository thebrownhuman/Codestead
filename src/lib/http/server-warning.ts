/**
 * Text to add after a success message when the server says the change went
 * through but something after it did not (`warning` in the response body).
 */
export function serverWarning(body: unknown): string {
  const warning = body && typeof body === "object" ? (body as { warning?: unknown }).warning : null;
  return typeof warning === "string" && warning ? ` ${warning}` : "";
}
