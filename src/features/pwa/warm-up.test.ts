// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCardWorker } from "@/features/member-card/card-cache";
import { __resetUpdateHolds, setUpdateStarting } from "@/lib/update-hold";
import { warmOffline } from "./warm-up";

const old = { postMessage: vi.fn() };
const register = vi.fn(() => Promise.resolve({ active: old }));
const get = vi.fn(() => Promise.resolve(new Response("{}")));

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubGlobal("fetch", get);
  vi.stubGlobal("caches", { open: () => Promise.reject(new Error("no storage")) });
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { controller: old, register },
  });
});
afterEach(() => {
  __resetUpdateHolds();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("[P5-02] the old worker is left alone while a tapped update starts (KI-370)", () => {
  it("[P5-02] otherwise the warm-up refreshes the shell and fetches the Wallet through it", async () => {
    await warmOffline("/wallet");
    expect(old.postMessage).toHaveBeenCalledExactlyOnceWith({ type: "refresh-shell" });
    expect(get).toHaveBeenCalled();
  });

  it("[P5-02] no warm-up after the tap", async () => {
    setUpdateStarting(true);
    await warmOffline("/wallet");
    expect(register).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it("[P5-02] a tap while the warm-up or a card registers: no message and no fetch follow", async () => {
    register.mockImplementationOnce(() => {
      setUpdateStarting(true);
      return Promise.resolve({ active: old });
    });
    await warmOffline("/wallet");
    setUpdateStarting(true);
    await registerCardWorker();
    expect(old.postMessage).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });
});
