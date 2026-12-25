/**
 * Set by `requireAuth` when it refuses the account itself (suspended, setup or
 * authenticator step missing, temporary password). Only this server can say so:
 * a 403 without the header may come from a proxy page, a rejected request
 * origin, or a rule about one action, and none of those end the session.
 */
export const SESSION_DENIAL_HEADER = "x-codestead-session";
export const SESSION_DENIAL_VALUE = "denied";

/**
 * True when the server ended this signed-in session, which is the only reason
 * to erase the learner's unsent answers and drafts and return to sign in.
 * Reads the status and one header, never the body.
 */
export function isSessionDenial(response: Pick<Response, "status" | "headers">) {
  return response.status === 401
    || (response.status === 403
      && response.headers.get(SESSION_DENIAL_HEADER) === SESSION_DENIAL_VALUE);
}
