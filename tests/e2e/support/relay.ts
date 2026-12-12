import { type APIRequestContext, test } from "@playwright/test";
import { retryOnReset } from "./route-fetch";
import { testApiHeaders } from "./test";

const RELAY = "/api/test/relay-realtime";

/**
 * What the worker's publish job does with the shop's queued realtime hints (no worker runs in E2E). The one path
 * every spec takes to `/api/test/relay-realtime`, so both retries below live in one place:
 *  - a reset socket (KI-112): Playwright's keep-alive pool reused a socket the server was closing as idle, so the
 *    server never read the request; `retryOnReset` sends it once more.
 *  - a 5xx (KI-77): under heavy local load a Redis command outlives ioredis's 750 ms `commandTimeout`, the route's
 *    transaction rolls back and it answers 500; one more try after `pauseMs`. CI has never needed it.
 * Both are safe: `relayShopRealtime` marks rows dispatched in the same transaction that publishes them, so a failed
 * run leaves them queued, and a retry after a run that did commit finds nothing and fails the callers' `>= 1`.
 * A 4xx (a bad request) and a second 5xx fail with the status and body. A run that needed the 5xx retry says so:
 * a `warning` annotation on the test (P4-10 criterion 13), so a passing report still shows the load it met.
 */
export async function relay(
  request: APIRequestContext,
  shopId: string,
  { pauseMs = 250 }: { pauseMs?: number } = {},
): Promise<number> {
  const send = () =>
    retryOnReset(() => request.post(RELAY, { data: { shopId }, headers: testApiHeaders() }));
  let res = await send();
  if (res.status() >= 500) {
    const first = res.status();
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
    res = await send();
    annotateRetry(`${RELAY} answered ${String(first)}, retried once → ${String(res.status())}`);
  }
  if (!res.ok()) {
    throw new Error(`POST ${RELAY} answered ${String(res.status())}: ${await res.text()}`);
  }
  return ((await res.json()) as { delivered: number }).delivered;
}

/** Adds the retry note to the running test's report; outside a test (a global setup) there is no report to add to. */
function annotateRetry(description: string): void {
  let info: ReturnType<typeof test.info>;
  try {
    info = test.info();
  } catch {
    return;
  }
  info.annotations.push({ type: "warning", description });
}
