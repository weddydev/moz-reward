// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERSONAL_CACHES } from "@/features/member-card/personal-caches";

const clearAccountDataOnDevice = vi.fn(() => Promise.resolve());

async function prepare(load: () => unknown): Promise<() => Promise<void>> {
  vi.resetModules();
  vi.doMock("./clear-device", load as () => Record<string, unknown>);
  const { prepareDeviceClear } = await import("./clear-on-sign-out");
  return prepareDeviceClear();
}

describe("[P5-14] sign-out's clean-up loads on the press", () => {
  const reportError = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("reportError", reportError);
    window.localStorage.setItem("moz:request-queue:v1", "[1]");
    window.sessionStorage.setItem("moz.ingot-poured.x", "1");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock("./clear-device");
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("[P5-14] with its code there, that clears the device, and only once the session has ended", async () => {
    const clear = await prepare(() => ({ clearAccountDataOnDevice }));
    expect(clearAccountDataOnDevice).not.toHaveBeenCalled();
    await clear();
    expect(clearAccountDataOnDevice).toHaveBeenCalledOnce();
    expect(window.localStorage.length).toBe(1);
  });

  it("[P5-14] when its code can't be fetched, nothing of the account stays in storage, and it is reported", async () => {
    const clear = await prepare(() => {
      throw new Error("Failed to load chunk");
    });
    await clear();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(reportError).toHaveBeenCalledOnce();
  });

  it("[P5-14] when its code never arrives, the device is cleared after the time limit", async () => {
    const clear = await prepare(() => new Promise(() => undefined));
    vi.useFakeTimers();
    const done = clear();
    await vi.advanceTimersByTimeAsync(4_900);
    expect(window.localStorage.length).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    await done;
    expect(window.localStorage.length).toBe(0);
  });

  /** What the phone keeps of a person outside storage: the caches, and the worker that fills them and shows notices. */
  function personKept(deleteCache: () => Promise<boolean> = () => Promise.resolve(true)) {
    const deleted = vi.fn<(name: string) => Promise<boolean>>(deleteCache);
    const told = vi.fn<(message: unknown) => void>();
    vi.stubGlobal("caches", { delete: deleted });
    vi.stubGlobal("navigator", {
      onLine: false,
      serviceWorker: { controller: { postMessage: told } },
    });
    return { deleted, told };
  }

  it("[P5-14] without its code, the cached card, Wallet and photos go too, and the worker forgets the person", async () => {
    const { deleted, told } = personKept();
    const clear = await prepare(() => {
      throw new Error("Failed to load chunk");
    });
    await clear();
    expect(deleted.mock.calls.map(([name]) => name)).toEqual([...PERSONAL_CACHES]);
    expect(told).toHaveBeenCalledExactlyOnceWith({ type: "signed-out" });
  });

  it("[P5-14] a cache delete that never answers, or is refused, doesn't hold the sign-out", async () => {
    personKept(() => new Promise(() => undefined));
    const clear = await prepare(() => {
      throw new Error("Failed to load chunk");
    });
    vi.useFakeTimers();
    let done = false;
    void clear().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1_100);
    expect(done).toBe(true);
    vi.useRealTimers();
    personKept(() => Promise.reject(new Error("SecurityError")));
    await clear();
  });

  it("[P5-14] a tab closed while its code is on the way clears the device at once; once cleared, a page left clears nothing", async () => {
    const { deleted, told } = personKept();
    let arrive: ((mod: unknown) => void) | undefined;
    const clear = await prepare(() => new Promise((resolve) => (arrive = resolve)));
    await vi.waitFor(() => {
      expect(arrive).toBeDefined();
    });
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.length).toBe(1); // the session hasn't ended yet
    const done = clear();
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(deleted).toHaveBeenCalledTimes(PERSONAL_CACHES.length);
    expect(told).toHaveBeenCalledOnce();
    arrive?.({ clearAccountDataOnDevice });
    await done;
    window.localStorage.setItem("moz:request-queue:v1", "[2]");
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.length).toBe(1);
  });

  it("[P5-14] without its code, analytics stay off in the other tabs of someone who withdrew consent", async () => {
    window.localStorage.setItem("umami.disabled", "1");
    const clear = await prepare(() => {
      throw new Error("Failed to load chunk");
    });
    await clear();
    expect(Object.entries(window.localStorage)).toEqual([["umami.disabled", "1"]]);
  });
});
