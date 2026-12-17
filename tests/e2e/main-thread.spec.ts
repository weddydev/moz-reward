import { throttleCpu } from "./support/cpu-throttle";
import { judgeMainThread, type Judged, traceMainThread } from "./support/main-thread";
import { expect, test } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * The long-task verdict itself (KI-378): it forgives a run in which the runner starved the page, so this proves in a
 * real throttled browser that it can't forgive us. The specs that use it: `wipe`, `gilded-gate`, `fx`.
 */

/** Either way of failing: at once, or in every run when the runner starves the page while we hold it up. */
const OVER = /main-thread work over its limit|the main thread was held up in all/;

/** Long tasks of a throttled page while `act` runs in it, judged against 65 ms. */
async function measure(
  page: Page,
  { cdp, rate }: Awaited<ReturnType<typeof throttleCpu>>,
  act: () => Promise<void>,
): Promise<Judged[]> {
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  const stop = await traceMainThread(page);
  const long = page.evaluate(
    () =>
      new Promise<{ start: number; ms: number }[]>((resolve) => {
        const seen: { start: number; ms: number }[] = [];
        const add = (list: PerformanceEntry[]): void => {
          for (const e of list) seen.push({ start: e.startTime, ms: e.duration });
        };
        const o = new PerformanceObserver((list) => {
          add(list.getEntries());
        });
        o.observe({ type: "longtask", buffered: false });
        setTimeout(() => {
          add(o.takeRecords());
          resolve(seen);
        }, 1_000);
      }),
  );
  await act();
  const tasks = await long;
  const thread = await stop();
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  return tasks.map((t) => {
    const { cpu, parts } = thread.during(t.start, t.ms);
    return { what: parts, ms: t.ms, cpu, limit: 65 };
  });
}

test("[PD-08] long-task verdict: 80 ms of our own work fails at 4× CPU @perf", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "CPU throttling is a Chromium DevTools feature");
  await page.goto("/sign-in");
  // Out here, not in the measurement: a host too slow to judge skips, and `rejects` would take that for a verdict.
  const cpu = await throttleCpu(page, test.info());
  const loops: Judged[] = [];
  await expect(
    judgeMainThread(test.info(), async () => {
      const judged = await measure(page, cpu, () =>
        page.evaluate(() => {
          setTimeout(() => {
            const from = performance.now();
            while (performance.now() - from < 80);
          }, 200);
        }),
      );
      loops.push(...judged.filter((j) => j.ms >= 79));
      return judged;
    }),
  ).rejects.toThrow(OVER);
  // It failed for the right reason: the trace read the loop as CPU time. Without this a reading stuck at 0 would fail
  // too, as a stall in all runs, and the specs would then forgive our work. The best run counts: the runner can starve
  // one of them.
  const share = Math.max(0, ...loops.map((j) => j.cpu / j.ms));
  expect(share, `CPU share of the loop: ${JSON.stringify(loops)}`).toBeGreaterThanOrEqual(0.5);
});

test("[PD-08] long-task verdict: a thread blocked by a synchronous request fails too @perf", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "CPU throttling is a Chromium DevTools feature");
  await page.route("**/api/held", async (route) => {
    await new Promise((r) => setTimeout(r, 150));
    await route.fulfill({ body: "ok" });
  });
  await page.goto("/sign-in");
  // Out here, not in the measurement: a host too slow to judge skips, and `rejects` would take that for a verdict.
  const cpu = await throttleCpu(page, test.info());
  await expect(
    judgeMainThread(test.info(), () =>
      measure(page, cpu, () =>
        page.evaluate(() => {
          setTimeout(() => {
            const x = new XMLHttpRequest();
            x.open("GET", "/api/held", false);
            x.send();
          }, 200);
        }),
      ),
    ),
  ).rejects.toThrow(OVER);
});
