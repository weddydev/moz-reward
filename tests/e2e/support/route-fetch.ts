import type { APIResponse, Route } from "@playwright/test";

/** A reset socket under Playwright's own request (no response was read, so nothing was half-delivered). */
export const RESET = /ECONNRESET|socket hang up|ECONNREFUSED/;

/**
 * `send()` once more when the first try died on a reset socket (KI-112): Playwright's keep-alive pool reused a socket
 * the server was closing as idle, so the server never read the request. One retry only; any other error is thrown.
 * Callers keep the rule that makes a retry safe: an idempotent request, or a test-API POST whose caller checks the
 * result (a retry after a run would find nothing left to do and fail that check, so nothing is hidden).
 */
export async function retryOnReset<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (err) {
    if (!RESET.test(String(err))) throw err;
    return send();
  }
}

/**
 * `route.fetch()` with one retry on a reset connection (KI-112). Playwright sends the intercepted request again over
 * its own keep-alive pool; when the server has just closed an idle socket that the pool reuses, the request fails with
 * `read ECONNRESET` before any byte of the answer, and the route handler's throw fails the test. Only for idempotent
 * requests (static chunks, page GETs): an app POST is never re-sent.
 */
export async function routeFetch(route: Route): Promise<APIResponse> {
  if (route.request().method() !== "GET") return route.fetch();
  return retryOnReset(() => route.fetch());
}
