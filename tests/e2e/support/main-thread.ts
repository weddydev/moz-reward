import type { Page } from "@playwright/test";

/** One main-thread task from a Chromium trace: `start` on the page's `performance.now()` clock. */
export interface MainTask {
  start: number;
  wall: number;
  cpu: number;
  /** Its largest parts by own wall time (`name wall/cpu`). */
  parts: string;
}

interface TraceEvent {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  ts: number;
  dur?: number;
  tdur?: number;
  args?: { data?: { functionName?: string; url?: string; type?: string } };
}

const SYNC = "moz-trace-sync";

/** Records `page`'s main-thread tasks (Chromium only) from now until the returned function is called. */
export async function traceMainThread(page: Page): Promise<() => Promise<MainTask[]>> {
  const browser = page.context().browser();
  if (!browser) throw new Error("no browser to trace");
  await browser.startTracing(page, {
    categories: [
      "blink.user_timing",
      "devtools.timeline",
      "disabled-by-default-devtools.timeline",
      "v8",
    ],
  });
  return async () => {
    const now = await page.evaluate((name) => performance.mark(name).startTime, SYNC);
    const raw = JSON.parse((await browser.stopTracing()).toString()) as {
      traceEvents: TraceEvent[];
    };
    const sync = raw.traceEvents.find((e) => e.name === SYNC);
    if (!sync) throw new Error("the trace has no sync mark");
    const own = raw.traceEvents
      .filter((e) => e.pid === sync.pid && e.tid === sync.tid && e.ph === "X" && e.dur)
      .sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
    return own
      .filter((e) => e.name === "RunTask" && (e.dur ?? 0) >= 40_000)
      .map((task) => {
        const end = task.ts + (task.dur ?? 0);
        const inside = own.filter((e) => e.ts >= task.ts && e.ts + (e.dur ?? 0) <= end);
        const self = new Map<string, { wall: number; cpu: number }>();
        const open: TraceEvent[] = [];
        const add = (e: TraceEvent, sign: number, by: TraceEvent): void => {
          const d = e.args?.data;
          const label = `${e.name}${d?.type ? `:${d.type}` : ""}${d?.functionName ? `:${d.functionName}` : ""}${d?.url ? `@${d.url.split("/").pop() ?? ""}` : ""}`;
          const v = self.get(label) ?? { wall: 0, cpu: 0 };
          v.wall += (sign * (by.dur ?? 0)) / 1000;
          v.cpu += (sign * (by.tdur ?? 0)) / 1000;
          self.set(label, v);
        };
        for (const e of inside) {
          let top = open.at(-1);
          while (top && top.ts + (top.dur ?? 0) <= e.ts) {
            open.pop();
            top = open.at(-1);
          }
          add(e, 1, e);
          if (top) add(top, -1, e);
          open.push(e);
        }
        return {
          start: now + (task.ts - sync.ts) / 1000,
          wall: (task.dur ?? 0) / 1000,
          cpu: (task.tdur ?? 0) / 1000,
          parts: [...self]
            .sort((a, b) => b[1].wall - a[1].wall)
            .slice(0, 8)
            .map(([n, v]) => `${n} ${v.wall.toFixed(0)}/${v.cpu.toFixed(0)}`)
            .join(", "),
        };
      });
  };
}

export const taskLine = (t: MainTask, from = 0): string =>
  `${(t.start - from).toFixed(0)}+${t.wall.toFixed(0)} cpu ${t.cpu.toFixed(0)} {${t.parts}}`;
