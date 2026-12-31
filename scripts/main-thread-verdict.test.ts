import { describe, expect, it, vi } from "vitest";
import {
  cpuWithin,
  judgeMainThread,
  mainTasks,
  STALL_RUNS,
  sortOver,
} from "../tests/e2e/support/main-thread";
import type { TestInfo } from "@playwright/test";

// tests/e2e/support/main-thread.ts (KI-378): which over-limit tasks are our work, and which are a starved runner.
describe("[PD-08] long-task verdict: our work or a stall", () => {
  const task = (ms: number, cpu: number) => ({ what: "t", ms, cpu, limit: 65 });

  it("[PD-08] over the limit in CPU time too is ours, whatever the wall time adds", () => {
    expect(sortOver([task(80, 80), task(84, 66)]).ours).toHaveLength(2);
    expect(sortOver([task(80, 80)]).stalled).toEqual([]);
  });

  it("[PD-08] over it in wall time only is a stall (CI 49854495114: 83 ms, 13 ms CPU); within it is neither", () => {
    expect(sortOver([task(83, 13)])).toEqual({ ours: [], stalled: [task(83, 13)] });
    expect(sortOver([task(65, 65)])).toEqual({ ours: [], stalled: [] });
  });

  it("[PD-08] CPU time in a window: whole tasks inside, the share of one partly inside, none outside", () => {
    const at = (start: number, wall: number, cpu: number) => ({ start, wall, cpu, parts: "" });
    // The window 100–200 reaches 1 ms further either way.
    expect(cpuWithin([at(100, 50, 40), at(160, 20, 20)], 100, 100)).toBe(60);
    expect(cpuWithin([at(181, 40, 40)], 100, 100)).toBe(20);
    expect(cpuWithin([at(10, 50, 50), at(300, 50, 50)], 100, 100)).toBe(0);
  });

  it("[PD-08] a trace's tasks on the page's clock; one without CPU times is refused, not read as a stall", () => {
    const at = (name: string, ts: number, dur: number, tdur?: number) => ({
      ...{ name, ts, dur, ph: "X", pid: 1, tid: 1 },
      ...(tdur === undefined ? {} : { tdur }),
    });
    expect(mainTasks([at("RunTask", 5_000, 2_000, 1_000), at("Paint", 5_500, 100)], 1_000)).toEqual(
      [{ start: 4, wall: 2, cpu: 1, parts: "" }],
    );
    // One task without it among others that have it is Chromium's rounding, not a blind trace.
    expect(mainTasks([at("RunTask", 1, 9, 9), at("RunTask", 20, 1)], 0)).toHaveLength(2);
    expect(() => mainTasks([at("RunTask", 1, 80_000), at("Paint", 2, 9, 9)], 0)).toThrow(/tdur/);
    expect(() => mainTasks([at("RunTask", 1, 80_000, 0)], 0)).toThrow(/tdur/);
    expect(() => mainTasks([at("Paint", 2, 9, 9)], 0)).toThrow(/no main-thread tasks/);
  });

  /** The verdict over a list of runs, one per measurement; how many were taken. */
  async function judge(
    runs: ReturnType<typeof task>[][],
  ): Promise<{ taken: number; error: string }> {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = { annotations: [], project: { name: "unit" }, timeout: 0 } as unknown as TestInfo;
    let taken = 0;
    const error = await judgeMainThread(info, () => Promise.resolve(runs[taken++] ?? [])).then(
      () => "",
      (e: unknown) => String(e),
    );
    vi.restoreAllMocks();
    return { taken, error };
  }

  it("[PD-08] a stall is measured again and passes once a run is clean", async () => {
    expect(await judge([[task(83, 13)], [task(52, 52)]])).toEqual({ taken: 2, error: "" });
  });

  it("[PD-08] our work fails on the run that shows it, also after a stall; a stall in every run fails", async () => {
    const ours = await judge([[task(80, 80)]]);
    expect(ours.taken).toBe(1);
    expect(ours.error).toContain("main-thread work over its limit");
    const later = await judge([[task(83, 13)], [task(80, 80)]]);
    expect(later.taken).toBe(2);
    expect(later.error).toContain("main-thread work over its limit");
    // [W6 419] Ours by a little: 74.5, 77.9 and 68 ms in three CI runs, each 5/5 alone. The median of three runs decides.
    const near = [task(78, 77.9)];
    const clean = [task(60, 60)];
    expect(await judge([near, clean, clean])).toEqual({ taken: 3, error: "" });
    expect(await judge([clean])).toEqual({ taken: 1, error: "" });
    const twice = await judge([near, clean, near]);
    expect(twice.taken).toBe(3);
    expect(twice.error).toContain("main-thread work over its limit");
    expect((await judge([near, near])).taken).toBe(2);
    expect((await judge([near, [task(80, 80)]])).error).toContain(
      "main-thread work over its limit",
    );
    // A stall is no clean run, so one near miss and a stall don't add up to a pass.
    expect((await judge([near, [task(83, 13)], clean])).error).not.toBe("");
    const always = await judge(Array.from({ length: STALL_RUNS + 1 }, () => [task(83, 13)]));
    expect(always.taken).toBe(STALL_RUNS);
    expect(always.error).toContain("held up in all 3 runs");
  });
});
