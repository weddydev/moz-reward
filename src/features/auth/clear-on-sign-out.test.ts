// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
});
