import { describe, expect, it, vi } from "vitest";
import {
  createSheetHistory,
  type HistoryHost,
  LEAVE_GUARD_MS,
  SHEET_STATE_KEY,
} from "./sheet-history";

/** A history with a list of entries; `go` fires popstate a tick later, as browsers do; `navigate` is a page push. */
function fakeHost() {
  const entries: unknown[] = [{ page: "start" }];
  let index = 0;
  let listener: (() => void) | null = null;
  const timers: { fn: () => void; ms: number }[] = [];
  const host: HistoryHost = {
    history: {
      get state() {
        return entries[index];
      },
      pushState(state: unknown) {
        entries.splice(index + 1);
        entries.push(state);
        index += 1;
      },
      go(delta = 0) {
        timers.push({
          fn: () => {
            index = Math.max(0, Math.min(entries.length - 1, index + delta));
            listener?.();
          },
          ms: 0,
        });
      },
    },
    location: { href: "http://localhost/market/1" },
    addEventListener: (_type, fn) => {
      listener = fn;
    },
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
  };
  /** Runs queued timers (in order, new ones too) up to `maxMs`. */
  const flush = (maxMs = 0): void => {
    for (let guard = 0; guard < 50; guard += 1) {
      const at = timers.findIndex((t) => t.ms <= maxMs);
      if (at === -1) return;
      const [t] = timers.splice(at, 1);
      t?.fn();
    }
  };
  return {
    host,
    flush,
    entries,
    index: () => index,
    back: () => {
      host.history.go(-1);
      flush();
    },
    navigate: (page: string) => {
      host.history.pushState({ page }, "", page);
    },
    sheetTokenNow: () =>
      (entries[index] as Record<string, unknown> | undefined)?.[SHEET_STATE_KEY] ?? null,
  };
}

describe("[P4-04] sheet history: Back closes a sheet", () => {
  it("[P4-04] opening pushes one entry on the same address; Back closes the sheet and pushes nothing more", () => {
    const h = fakeHost();
    const sheets = createSheetHistory(h.host);
    const onBack = vi.fn();
    const token = sheets.open(onBack);
    expect(h.entries).toHaveLength(2);
    expect(h.sheetTokenNow()).toBe(token);
    h.back();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(h.index()).toBe(0);
    expect(sheets.size).toBe(0);
    // The sheet's own close after Back takes nothing more off.
    sheets.close(token);
    h.flush();
    expect(h.index()).toBe(0);
  });

  it("[P4-04] closing by other means takes the entry back off once, and closes nothing on that popstate", () => {
    const h = fakeHost();
    const sheets = createSheetHistory(h.host);
    const onBack = vi.fn();
    const token = sheets.open(onBack);
    sheets.close(token);
    sheets.close(token); // a second close is a no-op (no double Back)
    h.flush();
    expect(h.index()).toBe(0);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("[P4-04] a sheet unmounted by a navigation leaves the new page's entry alone", () => {
    const h = fakeHost();
    const sheets = createSheetHistory(h.host);
    const token = sheets.open(vi.fn());
    h.navigate("/market");
    sheets.close(token);
    h.flush();
    expect(h.index()).toBe(2);
    expect(h.entries[2]).toEqual({ page: "/market" });
  });

  it("[P4-04] stacked sheets: Back closes the top one only; a jump back closes both, top first", () => {
    const h = fakeHost();
    const sheets = createSheetHistory(h.host);
    const order: string[] = [];
    sheets.open(() => order.push("lower"));
    sheets.open(() => order.push("upper"));
    h.back();
    expect(order).toEqual(["upper"]);
    expect(sheets.size).toBe(1);

    const h2 = fakeHost();
    const s2 = createSheetHistory(h2.host);
    const order2: string[] = [];
    s2.open(() => order2.push("lower"));
    s2.open(() => order2.push("upper"));
    h2.host.history.go(-2);
    h2.flush();
    expect(order2).toEqual(["upper", "lower"]);
  });

  it("[P4-04] leave() takes every open entry off without closing the sheets, then resolves", async () => {
    const h = fakeHost();
    const sheets = createSheetHistory(h.host);
    const onBack = vi.fn();
    sheets.open(onBack);
    sheets.open(onBack);
    const left = sheets.leave();
    h.flush();
    await left;
    expect(h.index()).toBe(0);
    expect(onBack).not.toHaveBeenCalled();
    expect(sheets.size).toBe(0);
  });

  it("[P4-04] leave() resolves at once with no sheet open, and after the guard when no popstate comes", async () => {
    const h = fakeHost();
    const sheets = createSheetHistory(h.host);
    await sheets.leave();
    sheets.open(vi.fn());
    // A browser that never answers `go`: drop the queued popstate, run only the guard.
    h.host.history.go = () => {};
    const left = sheets.leave();
    h.flush(LEAVE_GUARD_MS);
    await expect(left).resolves.toBeUndefined();
  });

  it("[P4-04] a popstate onto an entry it doesn't know (a refresh on an old sheet entry) closes everything open", () => {
    const h = fakeHost();
    const sheets = createSheetHistory(h.host);
    const onBack = vi.fn();
    h.host.history.pushState({ [SHEET_STATE_KEY]: "stale" }, "", "");
    sheets.open(onBack);
    h.back();
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
