/**
 * Reads a response body that should be a JSON object.
 *
 * A proxy or a crashed server can answer with an HTML page, an empty body or a
 * cut-off one, with any status. Those all come back as `null`, so the caller
 * shows its own message instead of the JSON parser's. An aborted request still
 * rejects, because callers handle that apart from a bad answer.
 */
export async function readJsonBody<T extends object>(response: Response): Promise<Partial<T> | null> {
  try {
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? body as Partial<T> : null;
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    return null;
  }
}
