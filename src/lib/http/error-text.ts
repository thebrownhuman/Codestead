/** Short codes that several routes answer with, as a sentence for a person. */
const TEXTS: Readonly<Record<string, string>> = {
  ADMIN_REQUIRED: "Only an administrator can do this.",
  FRESH_MFA_REQUIRED: "Confirm with your authenticator code first, then try again.",
  IDEMPOTENCY_MISMATCH: "This request was already sent with other values. Refresh, then try again.",
  INVALID_INPUT: "Some of the entered values are missing or not valid. Check them and try again.",
  INVALID_REQUEST: "Some of the entered values are missing or not valid. Check them and try again.",
  NOT_FOUND: "This no longer exists. Refresh to see the current list.",
  REASON_REQUIRED: "Enter a reason first.",
  REQUEST_ORIGIN_REJECTED: "This page was not opened from Codestead's own address. Open it from there and try again.",
  VERSION_CONFLICT: "This changed since you opened it. Refresh before you try again.",
  WRITE_CONFLICT: "Something else changed this at the same moment. Refresh, then try again.",
};
const CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/u;

/** Written by the browser for programmers: no connection, a web page in place of an answer, a timeout. */
function isBrowserError(cause: Error): boolean {
  return cause instanceof TypeError || cause instanceof SyntaxError || cause instanceof DOMException;
}

/**
 * The text to show for a failed request. Sentences from the server are shown as
 * they are and known codes are explained, first with the screen's own `texts`.
 * Everything else (a new code, no text, the browser's own words) says
 * nothing to a person, so the screen's `fallback` sentence is shown instead.
 */
export function errorText(cause: unknown, fallback: string, texts: Readonly<Record<string, string>> = {}): string {
  if (!(cause instanceof Error) || isBrowserError(cause)) return fallback;
  const message = cause.message.trim();
  if (CODE.test(message)) return texts[message] ?? TEXTS[message] ?? fallback;
  return message || fallback;
}
