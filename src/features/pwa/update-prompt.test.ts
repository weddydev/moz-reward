// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUpdateHolds, holdUpdates, updateStarting } from "@/lib/update-hold";

type Action = { label: string; onPress: () => void; onDismiss: () => void };
const toasts = new Map<number, Action>();
let nextId = 1;
vi.mock("@/components/ui/Toast", () => ({
  toast: (_message: string, _tone: string, action: Action) => {
    toasts.set(nextId, action);
    return nextId++;
  },
  dismissToast: (id: number) => toasts.delete(id),
}));

import { APPLY_TIMEOUT_MS, startUpdatePrompt, UPDATE_CHECK_MS, updatePage } from "./update-prompt";

class FakeWorker extends EventTarget {
  state = "installed";
  postMessage = vi.fn();
}
class FakeRegistration extends EventTarget {
  active = new FakeWorker();
  installing: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  update = vi.fn(() => Promise.resolve());
}
class FakeContainer extends EventTarget {
  constructor(readonly ready: Promise<FakeRegistration>) {
    super();
  }
}

let reg: FakeRegistration;
let sw: FakeContainer;
let stop: () => void;
let reload: ReturnType<typeof vi.spyOn>;
let online = true;

const start = async (container = sw): Promise<() => void> => {
  const end = startUpdatePrompt(container as unknown as ServiceWorkerContainer);
  await vi.advanceTimersByTimeAsync(0);
  return end;
};
/** A new version installs and waits, as the browser reports it. */
const arrive = (): FakeWorker => {
  const worker = new FakeWorker();
  reg.installing = worker;
  reg.dispatchEvent(new Event("updatefound"));
  reg.installing = null;
  reg.waiting = worker;
  worker.dispatchEvent(new Event("statechange"));
  return worker;
};
const takeOver = (worker: FakeWorker): void => {
  reg.waiting = null;
  worker.state = "activated";
  worker.dispatchEvent(new Event("statechange"));
  sw.dispatchEvent(new Event("controllerchange"));
};
/** A version introduces itself to this tab (sw.js "find-update"). */
const introduce = (worker: FakeWorker, waiting: boolean): void => {
  const data = { type: "new-version", waiting };
  const event = new MessageEvent("message", { data });
  Object.defineProperty(event, "source", { value: worker });
  sw.dispatchEvent(event);
};
const offered = (): number => toasts.size;
/** The toast's own button: it closes the toast, then calls the action. */
const press = (which: "onPress" | "onDismiss"): void => {
  const [[id, action]] = [...toasts] as [[number, Action]];
  toasts.delete(id);
  action[which]();
};

beforeEach(async () => {
  vi.useFakeTimers();
  online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  reload = vi.spyOn(updatePage, "reload").mockImplementation(() => undefined);
  reg = new FakeRegistration();
  sw = new FakeContainer(Promise.resolve(reg));
  stop = await start();
});
afterEach(() => {
  stop();
  toasts.clear();
  __resetUpdateHolds();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("[P5-02] update prompt", () => {
  it("[P5-02] nothing to offer until a version waits; a first install taking over never reloads", () => {
    expect(offered()).toBe(0);
    sw.dispatchEvent(new Event("controllerchange"));
    expect(offered()).toBe(0);
    expect(reload).not.toHaveBeenCalled();
  });

  it("[P5-02] a version already waiting when the page opens is offered", async () => {
    stop();
    reg.waiting = new FakeWorker();
    stop = await start();
    expect(offered()).toBe(1);
  });

  it("[P5-02] only a tap applies it, and the page reloads once", () => {
    const worker = arrive();
    expect(offered()).toBe(1);
    expect(worker.postMessage).not.toHaveBeenCalled();
    press("onPress");
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ type: "apply-update" });
    expect(reload).not.toHaveBeenCalled();
    takeOver(worker);
    sw.dispatchEvent(new Event("controllerchange"));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(offered()).toBe(0);
  });

  it("[P5-02] from the tap until the version starts, the old worker is to be left alone (KI-370)", () => {
    const worker = arrive();
    expect(updateStarting()).toBe(false);
    press("onPress");
    expect(updateStarting()).toBe(true);
    // Still so when the version is late and the toast is offered again.
    vi.advanceTimersByTime(APPLY_TIMEOUT_MS);
    expect(offered()).toBe(1);
    expect(updateStarting()).toBe(true);
    takeOver(worker);
    expect(updateStarting()).toBe(false);
  });

  it("[P5-02] a tapped version that is replaced frees the old worker again", () => {
    const worker = arrive();
    press("onPress");
    worker.state = "redundant";
    worker.dispatchEvent(new Event("statechange"));
    expect(updateStarting()).toBe(false);
  });

  it("[P5-02] another tab applied it: the toast goes, this tab never reloads", () => {
    const worker = arrive();
    takeOver(worker);
    expect(offered()).toBe(0);
    expect(reload).not.toHaveBeenCalled();
  });

  it("[P5-02] a tap just after another tab applied it does nothing", () => {
    const worker = arrive();
    reg.waiting = null;
    press("onPress");
    sw.dispatchEvent(new Event("controllerchange"));
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("[P5-02] hidden while a flow is open, back when it closes", () => {
    const release = holdUpdates("redeem-code");
    arrive();
    expect(offered()).toBe(0);
    release();
    expect(offered()).toBe(1);
    const again = holdUpdates("celebration");
    expect(offered()).toBe(0);
    again();
    expect(offered()).toBe(1);
  });

  it("[P5-02] a flow opened between the tap and the new version delays the reload until it closes", () => {
    const worker = arrive();
    press("onPress");
    const release = holdUpdates("pending-request");
    takeOver(worker);
    expect(reload).not.toHaveBeenCalled();
    release();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("[P5-13] a version that starts while a flow is open frees the offline warm-up at once, not at the reload", () => {
    const worker = arrive();
    press("onPress");
    const release = holdUpdates("pending-request");
    expect(updateStarting()).toBe(true);
    takeOver(worker);
    expect(updateStarting()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    release();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("[P5-02] hidden while offline, offered once back online", () => {
    online = false;
    arrive();
    expect(offered()).toBe(0);
    online = true;
    window.dispatchEvent(new Event("online"));
    expect(offered()).toBe(1);
    online = false;
    window.dispatchEvent(new Event("offline"));
    expect(offered()).toBe(0);
  });

  it("[P5-02] closed by the person: not offered again for that version, but for a newer one", () => {
    arrive();
    press("onDismiss");
    window.dispatchEvent(new Event("online"));
    expect(offered()).toBe(0);
    arrive();
    expect(offered()).toBe(1);
  });

  it("[P5-02] a version that is slow to start is offered again; a late start still reloads, once", () => {
    const worker = arrive();
    press("onPress");
    vi.advanceTimersByTime(APPLY_TIMEOUT_MS - 1);
    expect(offered()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(offered()).toBe(1);
    takeOver(worker);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(offered()).toBe(0);
  });

  it("[P5-02] tapped, then another portal's shell takes over: the new shell reloads, also when it started in between", async () => {
    const worker = arrive();
    press("onPress");
    stop();
    stop = await start();
    expect(offered()).toBe(0);
    takeOver(worker);
    expect(reload).toHaveBeenCalledTimes(1);

    const next = new FakeWorker();
    reg.waiting = next;
    stop = await start();
    press("onPress");
    stop();
    takeOver(next);
    expect(reload).toHaveBeenCalledTimes(1);
    stop = await start();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("[P5-02] offered again after a slow start and then closed: the earlier tap no longer counts", () => {
    const worker = arrive();
    press("onPress");
    vi.advanceTimersByTime(APPLY_TIMEOUT_MS);
    press("onDismiss");
    takeOver(worker);
    expect(reload).not.toHaveBeenCalled();
  });

  it("[P5-02] tapped, then replaced by a newer version: the newer one is offered, never applied unasked", () => {
    const worker = arrive();
    press("onPress");
    worker.state = "redundant";
    const newer = arrive();
    expect(offered()).toBe(1);
    expect(newer.postMessage).not.toHaveBeenCalled();
    takeOver(newer);
    expect(reload).not.toHaveBeenCalled();
  });

  it("[P5-02] an app brought back to the front looks for a new version, at most hourly", () => {
    document.dispatchEvent(new Event("visibilitychange"));
    expect(reg.update).not.toHaveBeenCalled();
    vi.advanceTimersByTime(UPDATE_CHECK_MS);
    reg.update.mockRejectedValueOnce(new TypeError("offline"));
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(reg.update).toHaveBeenCalledTimes(1);
  });

  it("[P5-14] a version that began to wait without this tab being told is offered when the tab comes back", () => {
    reg.waiting = new FakeWorker(); // WebKit: no `updatefound` in the second tab (CI 50119547220)
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(offered()).toBe(0);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(offered()).toBe(1);
    expect(reg.update).not.toHaveBeenCalled(); // still at most hourly
  });

  it.each(["installed", "installing"])(
    "[P5-14] WebKit: a version this tab never heard of (its state here still %s) introduces itself, and a tap applies it (KI-502)",
    (state) => {
      expect(reg.active.postMessage).toHaveBeenCalledExactlyOnceWith({ type: "find-update" });
      const worker = new FakeWorker();
      worker.state = state;
      introduce(worker, true);
      expect(reg.waiting).toBeNull();
      expect(offered()).toBe(1);
      press("onPress");
      expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ type: "apply-update" });
      takeOver(worker);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(offered()).toBe(0);
    },
  );

  it("[P5-14] an introduced version still installing is offered once installed; gone when another tab applies it (KI-502)", () => {
    const worker = new FakeWorker();
    worker.state = "installing";
    introduce(worker, false);
    expect(offered()).toBe(0);
    worker.state = "installed";
    worker.dispatchEvent(new Event("statechange"));
    expect(offered()).toBe(1);
    takeOver(worker);
    expect(offered()).toBe(0);
    expect(reload).not.toHaveBeenCalled();
  });

  it("[P5-14] an introduced version that started meanwhile is not offered, whatever the message says (KI-502)", () => {
    const worker = new FakeWorker();
    worker.state = "activated";
    introduce(worker, true);
    expect(offered()).toBe(0);
  });

  it("[P5-14] an introduced version the person closed the toast for is not offered again (KI-502)", () => {
    const worker = new FakeWorker();
    introduce(worker, true);
    press("onDismiss");
    introduce(worker, true);
    expect(offered()).toBe(0);
  });

  it("[P5-14] with a version already waiting nobody is asked, and other messages are ignored (KI-502)", async () => {
    sw.dispatchEvent(new MessageEvent("message", { data: null }));
    sw.dispatchEvent(new MessageEvent("message", { data: { type: "else" } }));
    expect(offered()).toBe(0);
    stop();
    reg.active.postMessage.mockClear();
    reg.waiting = new FakeWorker();
    stop = await start();
    expect(offered()).toBe(1);
    expect(reg.active.postMessage).not.toHaveBeenCalled();
  });

  it("[P5-02] stopped (another portal's shell takes over): the toast goes and nothing is heard", () => {
    const worker = arrive();
    stop();
    expect(offered()).toBe(0);
    takeOver(worker);
    arrive();
    expect(offered()).toBe(0);
    expect(reload).not.toHaveBeenCalled();
  });
});
