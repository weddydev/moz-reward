import type { APIResponse, Route } from "@playwright/test";

/** A reset socket under Playwright's own request (no response was read, so nothing was half-delivered). */
export const RESET = /ECONNRESET|socket hang up|ECONNREFUSED/;

/**
 * `route.fetch()` with one retry on a reset connection (KI-112). Playwright sends the intercepted request again over
 * its own keep-alive pool; when the server has just closed an idle socket that the pool reuses, the request fails with
 * `read ECONNRESET` before any byte of the answer, and the route handler's throw fails the test. Only for idempotent
 * requests (static chunks, page GETs): a POST is never re-sent.
 */
export async function routeFetch(route: Route): Promise<APIResponse> {
  try {
    return await route.fetch();
  } catch (err) {
    if (route.request().method() !== "GET" || !RESET.test(String(err))) throw err;
    return route.fetch();
  }
}
