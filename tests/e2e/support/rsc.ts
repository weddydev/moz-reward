import { expect, type Page, type Request } from "@playwright/test";

/**
 * KI-52: a `goto`/`reload` while the router's refresh after a server action is still streaming cancels it, and WebKit
 * logs "Failed to fetch RSC payload" / "Load failed" and may fall back to a browser navigation that interrupts ours
 * (CI 47587776569). Call `trackRsc(page)` before the page's first navigation, take `mark()` just before the action,
 * then `await refreshed(mark)`: it waits for a new refresh (an `_rsc=` request that isn't a prefetch; the router
 * queues it behind the action) to start and for no `_rsc=` request, prefetches included, to be left open.
 * One copy for every spec (FOLLOWUPS KI-52 line; it was copied into five specs).
 */
export function trackRsc(page: Page): {
  mark: () => number;
  refreshed: (mark: number) => Promise<void>;
} {
  const open = new Set<Request>();
  let started = 0;
  page.on("request", (r) => {
    if (!r.url().includes("_rsc=")) return;
    open.add(r);
    // Only the refresh counts: the nav links' prefetches (`next-router-prefetch`) restart around it too, and under
    // load they can start and finish before the refresh is sent.
    if (!r.headers()["next-router-prefetch"]) started += 1;
  });
  page.on("requestfinished", (r) => open.delete(r));
  page.on("requestfailed", (r) => open.delete(r));
  return {
    mark: () => started,
    refreshed: async (mark) => {
      await expect.poll(() => started > mark && open.size === 0, { timeout: 15_000 }).toBe(true);
    },
  };
}
