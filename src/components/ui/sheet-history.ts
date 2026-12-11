/**
 * Back closes an open sheet (P4-04 plan §9; FOLLOWUPS `[P4 brief]`, the P3 close review LOW): each overlay that asks
 * for it gets one history entry of its own while it is open, on the same address. Back (popstate) closes the top
 * one instead of leaving the page; closing it any other way (✕, Esc, a drag, a button) takes its entry back off, so
 * one Back never does nothing. The entry is only taken back while it is still the current one: an overlay unmounted
 * by a navigation, or one under a newer entry, leaves history alone. A flow that navigates from inside an open sheet
 * calls `leaveSheets()` first, so the new page replaces nothing and Back from it lands on the page, not the sheet.
 *
 * One manager per window (a module singleton through `sheetHistory()`); `createSheetHistory` takes the window's parts
 * so the unit test can drive it without a browser. The review sheet keeps its own URL-based entry (`RateVisit`).
 */

/** The parts of `window` the manager uses. */
export type HistoryHost = {
  history: Pick<History, "state" | "pushState" | "go">;
  location: Pick<Location, "href">;
  addEventListener: (type: "popstate", fn: () => void) => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
};

/** The key an entry carries in `history.state` (Next.js copies its own router state in beside it). */
export const SHEET_STATE_KEY = "mozSheet";
/** How long `leaveSheets` waits for its popstate before going on anyway (a browser that never fires one). */
export const LEAVE_GUARD_MS = 600;

type Entry = { token: string; onBack: () => void };

export type SheetHistory = {
  /** An overlay opened: push its entry; `onBack` runs when Back takes the user off it. Returns the entry's token. */
  open: (onBack: () => void) => string;
  /** The overlay closed or unmounted: take its entry back off if it is still the current one. */
  close: (token: string) => void;
  /** Before navigating from inside open sheets: take their entries off without closing them, then resolve. */
  leave: () => Promise<void>;
  /** Open entries, bottom first (tests). */
  readonly size: number;
};

export function createSheetHistory(host: HistoryHost): SheetHistory {
  const stack: Entry[] = [];
  /** Popstates this manager caused itself (`go`), which close nothing. */
  let ownPops = 0;
  let waiting: (() => void)[] = [];
  let seq = 0;

  const currentToken = (): string | null => {
    const state = host.history.state as Record<string, unknown> | null;
    const token = state?.[SHEET_STATE_KEY];
    return typeof token === "string" ? token : null;
  };

  const goBack = (steps: number): void => {
    ownPops += 1;
    host.history.go(-steps);
  };

  host.addEventListener("popstate", () => {
    if (ownPops > 0) {
      ownPops -= 1;
      const done = waiting;
      waiting = [];
      for (const fn of done) fn();
      return;
    }
    // Back (or a jump further back): every entry above the one now current closes, top first.
    const now = currentToken();
    const keep = now === null ? -1 : stack.findIndex((e) => e.token === now);
    const gone = stack.splice(keep + 1);
    for (const e of gone.reverse()) e.onBack();
  });

  return {
    open(onBack) {
      seq += 1;
      const token = `${String(Date.now())}-${String(seq)}`;
      host.history.pushState({ [SHEET_STATE_KEY]: token }, "", host.location.href);
      stack.push({ token, onBack });
      return token;
    },
    close(token) {
      const at = stack.findIndex((e) => e.token === token);
      if (at === -1) return;
      stack.splice(at, 1);
      // Only while it is still the current entry. A navigation that unmounts the sheet has written its own entry
      // first (Next.js writes history in an insertion effect, before the unmounted sheet's effects clean up), so
      // that entry is never taken away. At once, not a tick later: a quick Back right after ✕ must find it gone.
      if (currentToken() === token) goBack(1);
    },
    leave() {
      const top = stack.at(-1);
      const count = stack.length;
      stack.length = 0;
      if (!top || currentToken() !== top.token) return Promise.resolve();
      return new Promise<void>((resolve) => {
        let settled = false;
        const finish = (): void => {
          if (settled) return;
          settled = true;
          resolve();
        };
        waiting.push(finish);
        host.setTimeout(finish, LEAVE_GUARD_MS);
        goBack(count);
      });
    },
    get size() {
      return stack.length;
    },
  };
}

let shared: SheetHistory | null = null;

/** The window's manager (browser only). */
export function sheetHistory(): SheetHistory {
  shared ??= createSheetHistory({
    history: window.history,
    location: window.location,
    addEventListener: (type, fn) => {
      window.addEventListener(type, fn);
    },
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  });
  return shared;
}

/** Call before a navigation started from inside an open sheet (see the module note). Safe on the server and with none. */
export function leaveSheets(): Promise<void> {
  if (typeof window === "undefined" || shared === null) return Promise.resolve();
  return shared.leave();
}
