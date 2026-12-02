import { describe, expect, it } from "vitest";
import { freshArrivals } from "./arrivals";

const row = (id: string, minute: number) => ({
  id,
  requestedIso: `2026-12-02T10:${String(minute).padStart(2, "0")}:00.000Z`,
});

describe("freshArrivals (DESIGN §8.7, P2-A close code review M1)", () => {
  it("[P2-01] a request that arrives after the last render is fresh", () => {
    const before = [row("a", 1), row("b", 2)];
    expect(freshArrivals(before, [...before, row("c", 3)])).toEqual(["c"]);
  });

  it("[P2-01] the Overview's oldest-first list: approving a shown row brings the 6th into view, nothing arrived", () => {
    const all = [1, 2, 3, 4, 5, 6].map((m) => row(`r${String(m)}`, m));
    // The hook diffs the whole loaded list, then keeps what is shown (the first 5).
    const next = all.slice(1);
    expect(freshArrivals(all, next, 5)).toEqual([]);
  });

  it("[P2-01] a new request beyond the Overview's shown rows is not an arrival there", () => {
    const all = [1, 2, 3, 4, 5].map((m) => row(`r${String(m)}`, m));
    expect(freshArrivals(all, [...all, row("new", 9)], 5)).toEqual([]);
  });

  it("[P2-02] the board's newest-first page: a row leaving a full page brings an older row up, nothing arrived", () => {
    const page = [5, 4, 3].map((m) => row(`r${String(m)}`, m));
    const next = [row("r5", 5), row("r3", 3), row("r2", 2)];
    expect(freshArrivals(page, next)).toEqual([]);
  });

  it("[P2-02] the board: a new request at the top is fresh while an older one shifts in at the bottom", () => {
    const page = [5, 4, 3].map((m) => row(`r${String(m)}`, m));
    const next = [row("r9", 9), row("r5", 5), row("r4", 4)];
    expect(freshArrivals(page, next)).toEqual(["r9"]);
  });

  it("[P2-02] a request moved into the owner's queue inside the seen window is fresh (awaiting tab)", () => {
    const page = [row("r5", 5), row("r2", 2)];
    expect(freshArrivals(page, [row("r5", 5), row("r3", 3), row("r2", 2)])).toEqual(["r3"]);
  });

  it("[P2-01] an empty list before: every row is fresh", () => {
    expect(freshArrivals([], [row("a", 1), row("b", 2)])).toEqual(["a", "b"]);
  });
});
