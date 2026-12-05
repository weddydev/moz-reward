/**
 * Auth client calls return `{ data, error }` for HTTP errors but *throw* when the request never completes
 * (offline, DNS, server down). `withNetworkGuard` turns that throw into a user-facing message so forms never
 * hang on "Sending…" or raise an unhandled rejection (QA-1).
 */
export function networkErrorMessage(): string {
  return typeof navigator !== "undefined" && !navigator.onLine
    ? "You're offline. Check your connection and try again."
    : "We couldn't reach Moz Rewards. Please try again.";
}

export async function withNetworkGuard<T>(
  call: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
  try {
    return { ok: true, value: await call() };
  } catch {
    return { ok: false, message: networkErrorMessage() };
  }
}

/** fetch's own words for a request that got no answer (Chromium, WebKit, Firefox, React Native / undici). */
const NO_ANSWER = /failed to fetch|load failed|networkerror|network request failed|fetch failed/i;

/** True for a call that never got an answer (offline, or fetch's TypeError), not a bug in our code (P2-16). */
export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  return err instanceof TypeError && NO_ANSWER.test(err.message);
}

export const UNEXPECTED_ERROR_MESSAGE = "Something went wrong. Please try again.";

/**
 * The words for a call that threw (P2-C close security review S1): the network message when it never got an
 * answer; anything else is a bug, so it is reported first (`reportError` reaches the browser Sentry's global
 * handler) and the visitor gets plain words instead of "couldn't reach Moz Rewards".
 */
export function thrownErrorMessage(err: unknown): string {
  if (isNetworkError(err)) return networkErrorMessage();
  if (typeof globalThis.reportError === "function") globalThis.reportError(err);
  return UNEXPECTED_ERROR_MESSAGE;
}
