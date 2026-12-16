import { describe, expect, it } from "vitest";
import { cpuWithin, sortOver } from "../tests/e2e/support/main-thread";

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
});
