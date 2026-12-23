// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ init: vi.fn(), online: true }));
vi.mock("@/lib/env", () => ({ clientEnv: { NEXT_PUBLIC_SENTRY_ENABLED: true } }));
vi.mock("@/lib/sentry-browser", () => ({ initBrowserSentry: mocks.init }));

const state = (): string | undefined => document.documentElement.dataset.monitoring;
const goOnline = async (): Promise<void> => {
  mocks.online = true;
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(0);
};
/** Runs the module and its idle load (jsdom has no `requestIdleCallback`: the 1.5 s timer). */
const start = async (): Promise<void> => {
  vi.resetModules();
  await import("./instrumentation-client");
  expect(state()).toBe("loading");
  await vi.advanceTimersByTimeAsync(1_500);
};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.online = true;
  mocks.init.mockReset();
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => mocks.online);
});
afterEach(() => {
  vi.useRealTimers();
  delete document.documentElement.dataset.monitoring;
});

// The load that fails here stands for a chunk cut mid-fetch: either way the `import()` chain rejects.
const cut = (): never => {
  throw new Error("Failed to load chunk");
};

describe("[P5-13] browser monitoring's load", () => {
  it("[P5-13] cut mid-fetch: tried once more when the network is back", async () => {
    mocks.init.mockImplementationOnce(cut);
    await start();
    expect(state()).toBe("failed");
    await goOnline();
    expect(state()).toBe("on");
    await goOnline();
    expect(mocks.init).toHaveBeenCalledTimes(2);
  });

  it("[P5-13] cut twice: left for the next page load", async () => {
    mocks.init.mockImplementation(cut);
    await start();
    await goOnline();
    await goOnline();
    expect(state()).toBe("failed");
    expect(mocks.init).toHaveBeenCalledTimes(2);
  });

  it("[P5-13] offline from the start: waits for the network, and that wait is not the one retry", async () => {
    mocks.online = false;
    mocks.init.mockImplementationOnce(cut);
    await start();
    expect(state()).toBe("loading");
    expect(mocks.init).not.toHaveBeenCalled();
    await goOnline();
    expect(state()).toBe("failed");
    await goOnline();
    expect(state()).toBe("on");
  });
});
