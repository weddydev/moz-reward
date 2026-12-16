import { throttleCpu } from "./support/cpu-throttle";
import { judgeMainThread, type Judged, STALL_RUNS, traceMainThread } from "./support/main-thread";
import { expect, test } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * The long-task verdict itself (KI-378): it forgives a run in which the runner starved the page, so this proves in a
 * real throttled browser that it can't forgive us. The specs that use it: `wipe`, `gilded-gate`, `fx`.
 */

/** Long tasks of a throttled page while `act` runs in it, judged against 65 ms. */
async function measure(page: Page, act: () => Promise<void>): Promise<Judged[]> {
  const { cdp } = await throttleCpu(page, test.info());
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
  await expect(
    judgeMainThread(test.info(), () =>
      measure(page, () =>
        page.evaluate(() => {
          setTimeout(() => {
            const from = performance.now();
            while (performance.now() - from < 80);
          }, 200);
        }),
      ),
    ),
  ).rejects.toThrow(/main-thread work over its limit|held up in all/);
});

test("[PD-08] long-task verdict: blocking the thread without using CPU fails too, after every run shows it @perf", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "CPU throttling is a Chromium DevTools feature");
  await page.route("**/api/held", async (route) => {
    await new Promise((r) => setTimeout(r, 150));
    await route.fulfill({ body: "ok" });
  });
  await page.goto("/sign-in");
  let runs = 0;
  await expect(
    judgeMainThread(test.info(), () => {
      runs += 1;
      return measure(page, () =>
        page.evaluate(() => {
          setTimeout(() => {
            const x = new XMLHttpRequest();
            x.open("GET", "/api/held", false);
            x.send();
          }, 200);
        }),
      );
    }),
  ).rejects.toThrow(`held up in all ${String(STALL_RUNS)} runs`);
  expect(runs).toBe(STALL_RUNS);
});
