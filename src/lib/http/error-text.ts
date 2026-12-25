/** Short codes that several routes answer with, as a sentence for a person. */
const TEXTS: Readonly<Record<string, string>> = {
  ADMIN_REQUIRED: "Only an administrator can do this.",
  FRESH_MFA_REQUIRED: "Confirm with your authenticator code first, then try again.",
  INVALID_REQUEST: "Some of the entered values are missing or not valid. Check them and try again.",
  NOT_FOUND: "This no longer exists. Refresh to see the current list.",
  REASON_REQUIRED: "Enter a reason first.",
  VERSION_CONFLICT: "This changed since you opened it. Refresh before you try again.",
  WRITE_CONFLICT: "Something else changed this at the same moment. Refresh, then try again.",
};
const CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/u;

/**
 * The text to show for a failed request. Sentences from the server are shown as
 * they are and known codes are explained, first with the screen's own `texts`.
 * Everything else (a new code, no text, the browser's "Failed to fetch") says
 * nothing to a person, so the screen's `fallback` sentence is shown instead.
 */
export function errorText(cause: unknown, fallback: string, texts: Readonly<Record<string, string>> = {}): string {
  if (!(cause instanceof Error) || cause instanceof TypeError) return fallback;
  const message = cause.message.trim();
  if (CODE.test(message)) return texts[message] ?? TEXTS[message] ?? fallback;
  return message || fallback;
}
