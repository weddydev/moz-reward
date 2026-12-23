import { expect, type Page, type Request } from "@playwright/test";

/**
 * The page's network gone quiet, on a page that holds the live stream (`test.use({ realtime: true })`), for a spec
 * about to cut the network (KI-49). `networkidle` counts the stream: it settles only if the page went quiet for half
 * a second before the stream opened, and otherwise never.
 *
 * Call it before the page opens; the wait it returns ends once the monitoring chunk is in (an idle callback, a 1.5 s
 * timer in WebKit) and nothing but the stream has been under way for half a second. A timeout names what still was.
 */
export function watchNetwork(page: Page): () => Promise<void> {
  const open = new Set<Request>();
  let changed = Date.now();
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/sse/")) return;
    open.add(r);
    changed = Date.now();
  });
  const ended = (r: Request): void => {
    if (open.delete(r)) changed = Date.now();
  };
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  return async () => {
    await expect(page.locator("html")).not.toHaveAttribute("data-monitoring", "loading");
    await expect
      .poll(
        () => {
          if (open.size > 0) return [...open].map((r) => `${r.method()} ${r.url()}`);
          return Date.now() - changed >= 500 ? [] : ["quiet for less than 500 ms"];
        },
        { message: "requests still under way (the stream left out)", timeout: 15_000 },
      )
      .toEqual([]);
  };
}
