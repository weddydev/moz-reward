import { expect, type Page, type TestInfo } from "@playwright/test";

/**
 * Whose time was it (KI-378)? A long task or frame is measured in wall time, so it also counts time in which the
 * shared CI runner gave the page's main thread no CPU (seen: 83 ms with 13 ms of CPU, and a 98 ms frame with no
 * main-thread task of 40 ms in it). A Chromium trace holds both times for every task. CPU throttling is spent as
 * the thread's own CPU time, so work of ours reads the same in both.
 *
 * The verdict (`judgeMainThread`): the limits are the specs' own and don't move.
 * - over its limit in wall and in CPU time → our work: fails at once when it is more than `NEAR` over. A smaller
 *   miss is measured again and the median of three runs decides, as for the @fps tests (W6 419, 472, 479: 68 to 78 ms
 *   once, then 5/5 under): CPU time still differs between runners and runs;
 * - over it in wall time only → the thread was waiting: the whole measurement is taken again, and it must come in
 *   under the limit in wall time within `STALL_RUNS`. Something of ours that holds the thread up does so in every
 *   run, so it still fails (under throttling a blocked thread even reads as CPU time, and fails at once).
 */
export const STALL_RUNS = 3;
/** A run within 20% over its limit doesn't decide alone. The limits stay: two such runs of three fail. */
export const NEAR = 1.2;

export interface TraceEvent {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  ts: number;
  dur?: number;
  tdur?: number;
}

/** A main-thread task, on the page's `performance.now()` clock (ms). */
export interface MainTask {
  start: number;
  wall: number;
  cpu: number;
  /** The event names that took most of it (own wall/CPU ms), for the log. */
  parts: string;
}

export interface MainThread {
  /** CPU ms the main thread used between `start` and `start + ms`, and what it ran then. */
  during(start: number, ms: number): { cpu: number; parts: string };
}

const SYNC = "moz-trace-sync";

/** CPU time of `tasks` inside a window; a task partly inside counts for that part. */
export function cpuWithin(tasks: readonly MainTask[], start: number, ms: number): number {
  // Entries are rounded to 1 ms (long tasks) and tasks end a moment after their last script: 1 ms either side.
  const from = start - 1;
  const to = start + ms + 1;
  return tasks.reduce((sum, t) => {
    const inside = Math.min(to, t.start + t.wall) - Math.max(from, t.start);
    return inside > 0 && t.wall > 0 ? sum + t.cpu * (inside / t.wall) : sum;
  }, 0);
}

function partsOf(inside: readonly TraceEvent[]): string {
  const own = new Map<string, { wall: number; cpu: number }>();
  const add = (name: string, e: TraceEvent, sign: 1 | -1): void => {
    const v = own.get(name) ?? { wall: 0, cpu: 0 };
    v.wall += (sign * (e.dur ?? 0)) / 1000;
    v.cpu += (sign * (e.tdur ?? 0)) / 1000;
    own.set(name, v);
  };
  const open: TraceEvent[] = [];
  for (const e of inside) {
    while (open.length > 0 && (open.at(-1)?.ts ?? 0) + (open.at(-1)?.dur ?? 0) <= e.ts) open.pop();
    const parent = open.at(-1);
    add(e.name, e, 1);
    if (parent) add(parent.name, e, -1);
    open.push(e);
  }
  return [...own]
    .sort((a, b) => b[1].wall - a[1].wall)
    .slice(0, 4)
    .map(([name, v]) => `${name} ${v.wall.toFixed(0)}/${v.cpu.toFixed(0)}`)
    .join(", ");
}

/**
 * The main thread's tasks in a trace (`events`: its complete events, in order), `origin` being the trace time of the
 * page clock's 0. Throws when the trace can't tell CPU from wall time: every task would read as 0 ms of CPU, and every
 * long task of ours as a stall.
 */
export function mainTasks(events: readonly TraceEvent[], origin: number): MainTask[] {
  const run = events.filter((e) => e.name === "RunTask");
  if (run.length === 0) throw new Error("the trace has no main-thread tasks");
  if (!run.some((t) => (t.tdur ?? 0) > 0))
    throw new Error("the trace has no CPU times (no RunTask has tdur)");
  return run.map((t) => {
    const end = t.ts + (t.dur ?? 0);
    return {
      start: (t.ts - origin) / 1000,
      wall: (t.dur ?? 0) / 1000,
      cpu: (t.tdur ?? 0) / 1000,
      parts:
        (t.dur ?? 0) < 20_000
          ? ""
          : partsOf(events.filter((e) => e.ts >= t.ts && e.ts + (e.dur ?? 0) <= end)),
    };
  });
}

/** Records `page`'s main thread (Chromium only) from now until the returned function is called. */
export async function traceMainThread(page: Page): Promise<() => Promise<MainThread>> {
  const browser = page.context().browser();
  if (!browser) throw new Error("no browser to trace");
  await browser.startTracing(page, {
    // Tasks, style, layout and paint only: the JS engine's own categories slow the page down.
    categories: ["blink.user_timing", "devtools.timeline", "disabled-by-default-devtools.timeline"],
  });
  return async () => {
    const now = await page.evaluate((name) => performance.mark(name).startTime, SYNC);
    const trace = JSON.parse((await browser.stopTracing()).toString()) as {
      traceEvents: TraceEvent[];
    };
    const sync = trace.traceEvents.find((e) => e.name === SYNC);
    if (!sync) throw new Error("the trace has no sync mark");
    const events = trace.traceEvents
      .filter((e) => e.pid === sync.pid && e.tid === sync.tid && e.ph === "X" && (e.dur ?? 0) > 0)
      .sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
    const tasks = mainTasks(events, sync.ts - now * 1000);
    return {
      during: (start, ms) => ({
        cpu: cpuWithin(tasks, start, ms),
        parts: tasks
          .filter((t) => t.parts && t.start < start + ms && t.start + t.wall > start)
          .map((t) => `${t.wall.toFixed(0)}/${t.cpu.toFixed(0)} {${t.parts}}`)
          .join("; "),
      }),
    };
  };
}

/** Something measured in wall time against its limit, with the CPU time the main thread used during it (ms). */
export interface Judged {
  what: string;
  ms: number;
  cpu: number;
  limit: number;
}

export type Verdict = { ours: Judged[]; stalled: Judged[] };

export function sortOver(judged: readonly Judged[]): Verdict {
  const over = judged.filter((j) => j.ms > j.limit);
  return {
    ours: over.filter((j) => j.cpu > j.limit),
    stalled: over.filter((j) => j.cpu <= j.limit),
  };
}

const line = (j: Judged): string =>
  `${j.ms.toFixed(1)} ms against ${String(j.limit)}, ${j.cpu.toFixed(1)} ms of it CPU: ${j.what}`;

/** Runs `once` (a whole measurement) and judges what it returns, as described at the top of this file. */
export async function judgeMainThread(
  info: TestInfo,
  once: () => Promise<Judged[]>,
): Promise<void> {
  let near = 0;
  let clean = 0;
  const missed: string[] = [];
  for (let run = 1; ; run++) {
    const began = Date.now();
    const { ours, stalled } = sortOver(await once());
    if (ours.length > 0) near += 1;
    else if (stalled.length === 0) clean += 1;
    const far = ours.some((j) => j.cpu > j.limit * NEAR);
    if (far || near > 1 || (near > 0 && run >= STALL_RUNS && clean <= near))
      expect(ours.length > 0 ? ours.map(line) : missed, "main-thread work over its limit").toEqual(
        [],
      );
    if (clean > near) return;
    const over = [...ours, ...stalled].map(line);
    if (over.length > 0) {
      const kind = ours.length > 0 ? "near" : "stall";
      if (ours.length > 0) missed.push(...ours.map(line));
      info.annotations.push({
        type: `${kind === "near" ? "a little over" : "stalled"} (run ${String(run)})`,
        description: over.join(" | "),
      });
      console.warn(`[${kind}] ${info.project.name} run ${String(run)}: ${over.join(" | ")}`);
      if (kind === "stall" && run >= STALL_RUNS)
        expect(over, `the main thread was held up in all ${String(run)} runs`).toEqual([]);
    }
    // The next run gets the time this one took, so it can't turn a stall into a timeout.
    if (info.timeout > 0) info.setTimeout(info.timeout + 2 * (Date.now() - began));
  }
}
