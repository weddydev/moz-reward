// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InstallPromptEvent } from "@/lib/install-prepaint";
import { __resetInstall, closeGuide, installState, startInstall, useInstall } from "./store";

const DAY = 24 * 60 * 60 * 1000;
const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
let standalone = false;

type Outcome = "accepted" | "dismissed";

/** The browser offers its prompt; `answer` is the person's answer to it. */
function offer(): {
  prompt: ReturnType<typeof vi.fn<() => Promise<unknown>>>;
  answer: (o: Outcome) => void;
} {
  let answer: (o: Outcome) => void = () => undefined;
  const e = new Event("beforeinstallprompt", { cancelable: true }) as InstallPromptEvent;
  const prompt = vi.fn<() => Promise<unknown>>(() => Promise.resolve());
  e.prompt = prompt;
  e.userChoice = new Promise((done) => {
    answer = (outcome) => {
      done({ outcome });
    };
  });
  act(() => {
    window.dispatchEvent(e);
  });
  return { prompt, answer };
}

async function answered(outcome: Outcome): Promise<void> {
  const o = offer();
  await act(async () => {
    const done = startInstall();
    o.answer(outcome);
    await done;
  });
}

beforeEach(() => {
  standalone = false;
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return standalone;
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 1, 9) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.__mozInstall = null;
  __resetInstall();
});

describe("[P5-03] the install flow", () => {
  it("[P5-03] hidden until the browser offers its prompt", () => {
    const { result } = renderHook(useInstall);
    expect(result.current).toEqual({ mode: "hidden", chip: false, guideOpen: false });
    offer();
    expect(result.current).toMatchObject({ mode: "prompt", chip: true });
  });

  it("[P5-03] a prompt kept from before hydration shows the chip on the first effect", () => {
    window.__mozInstall = new Event("beforeinstallprompt") as InstallPromptEvent;
    expect(renderHook(useInstall).result.current.chip).toBe(true);
  });

  it("[P5-03] accepted: gone, and still gone if the browser offers again", async () => {
    const { result } = renderHook(useInstall);
    await answered("accepted");
    expect(result.current).toMatchObject({ mode: "hidden", chip: false });
    offer();
    expect(result.current).toMatchObject({ mode: "prompt", chip: false });
  });

  it("[P5-03] installed from the browser's own menu: gone", () => {
    const { result } = renderHook(useInstall);
    offer();
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    expect(result.current).toMatchObject({ mode: "hidden", chip: false });
  });

  it("[P5-03] declined: the chip is away for 14 days, the flow itself isn't", async () => {
    const { result } = renderHook(useInstall);
    const looked = (): void => {
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    };
    await answered("dismissed");
    offer();
    vi.setSystemTime(Date.now() + 13 * DAY);
    looked();
    expect(result.current).toMatchObject({ mode: "prompt", chip: false });
    vi.setSystemTime(Date.now() + DAY);
    looked();
    expect(result.current).toMatchObject({ mode: "prompt", chip: true });
  });

  it("[P5-03] a second tap while the prompt is open is ignored, and the chip stays until it is answered", async () => {
    const { result } = renderHook(useInstall);
    const o = offer();
    let first: Promise<boolean> | undefined;
    await act(async () => {
      first = startInstall();
      expect(await startInstall()).toBe(false);
    });
    expect(o.prompt).toHaveBeenCalledTimes(1);
    expect(result.current.chip).toBe(true);
    await act(async () => {
      o.answer("accepted");
      expect(await first).toBe(true);
    });
    expect(result.current.chip).toBe(false);
  });

  it("[P5-03] a prompt the browser refuses to show counts as no answer", async () => {
    const { result } = renderHook(useInstall);
    const o = offer();
    o.prompt.mockRejectedValue(new Error("NotAllowedError"));
    await act(async () => {
      expect(await startInstall()).toBe(false);
    });
    expect(window.localStorage.getItem("moz:install")).toBeNull();
    offer();
    expect(result.current.chip).toBe(true);
  });

  it("[P5-03] iPhone Safari: opens the guide; closing keeps the chip, Not now is a dismissal", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(SAFARI);
    const { result } = renderHook(useInstall);
    expect(result.current).toEqual({ mode: "ios-guide", chip: true, guideOpen: false });
    await act(async () => {
      await startInstall();
    });
    expect(result.current.guideOpen).toBe(true);
    act(() => {
      closeGuide();
    });
    expect(result.current).toMatchObject({ chip: true, guideOpen: false });
    act(() => {
      closeGuide(true);
    });
    expect(result.current).toMatchObject({ mode: "ios-guide", chip: false });
  });

  it("[P5-03] never in the installed app, nor in the Android app for the rest of the session", () => {
    standalone = true;
    const { result, unmount } = renderHook(useInstall);
    offer();
    expect(result.current.mode).toBe("hidden");
    unmount();
    standalone = false;
    window.sessionStorage.setItem("moz:android-app", "1");
    expect(renderHook(useInstall).result.current.mode).toBe("hidden");
  });

  it("[P5-04] a link opened from another Android app keeps the chip; our own app's hides it", () => {
    const referrer = vi.spyOn(document, "referrer", "get");
    referrer.mockReturnValue("android-app://com.google.android.gm/");
    const { result, unmount } = renderHook(useInstall);
    offer();
    expect(result.current).toMatchObject({ mode: "prompt", chip: true });
    unmount();
    referrer.mockReturnValue("android-app://com.mozrewards.app.staging/");
    expect(renderHook(useInstall).result.current.mode).toBe("hidden");
  });

  it("[P5-03] storage refused: a dismissal still holds for the visit", async () => {
    const refuse = (): never => {
      throw new Error("denied");
    };
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
    renderHook(useInstall);
    await answered("dismissed");
    offer();
    expect(installState()).toMatchObject({ mode: "prompt", chip: false });
  });
});
