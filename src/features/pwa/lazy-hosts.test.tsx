// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const warmOffline = vi.fn(() => Promise.resolve());
const stop = vi.fn();
const startUpdatePrompt = vi.fn(() => stop);
vi.mock("next/navigation", () => ({ usePathname: () => "/wallet" }));
vi.mock("./warm-up", () => ({ warmOffline }));
vi.mock("./update-prompt", () => ({ startUpdatePrompt }));
const connect = vi.fn();
vi.mock("@/features/preferences/after-hydration", () => ({ connect }));
vi.mock("@/lib/preferences", () => ({ applyMotionPreference: () => undefined }));
vi.mock("@/lib/sound", () => ({ armSound: () => undefined }));

import { ApplyPreferences } from "@/features/preferences/ApplyPreferences";
import { OfflineWarmup } from "./OfflineWarmup";
import { UpdateHost } from "./UpdateHost";

let online = true;
const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const backOnline = (): void => {
  online = true;
  window.dispatchEvent(new Event("online"));
};

beforeEach(() => {
  online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  vi.stubEnv("NODE_ENV", "production");
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

// A chunk asked for with no network fails as an uncaught "Load failed" on WebKit (CI 49540226362, KI-369).
describe("[P5-02] code that loads after the page is never asked for offline", () => {
  it("[P5-02] the warm-up waits for the connection", async () => {
    online = false;
    render(<OfflineWarmup />);
    await settle(1_700);
    expect(warmOffline).not.toHaveBeenCalled();
    backOnline();
    await vi.waitFor(() => {
      expect(warmOffline).toHaveBeenCalledExactlyOnceWith("/wallet");
    });
  });

  it("[P5-02] the update prompt waits for the connection", async () => {
    online = false;
    render(<UpdateHost />);
    await settle(50);
    expect(startUpdatePrompt).not.toHaveBeenCalled();
    backOnline();
    await vi.waitFor(() => {
      expect(startUpdatePrompt).toHaveBeenCalledTimes(1);
    });
  });

  it("[P5-09] the preferences and accessibility watchers wait for the connection", async () => {
    online = false;
    render(<ApplyPreferences account="none" />);
    await settle(50);
    expect(connect).not.toHaveBeenCalled();
    backOnline();
    await vi.waitFor(() => {
      expect(connect).toHaveBeenCalledExactlyOnceWith("none");
    });
  });

  it("[P5-02] leaving the page before the connection is back starts nothing", async () => {
    online = false;
    const { unmount } = render(<UpdateHost />);
    unmount();
    backOnline();
    await settle(50);
    expect(startUpdatePrompt).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });
});
