// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AccountPreferences,
  applyMotionPreference,
  isReducedMotion,
  MOTION_ATTRIBUTE,
  PREPAINT_SCRIPT,
  type PreferenceSaver,
  readMotionPreference,
  readSoundPreference,
  resetPreferencesForTest,
  resolveReducedMotion,
  RM_CLASS,
  setMotionPreference,
  setSoundPreference,
  STORAGE_KEYS,
  useMotionPreference,
  useSoundPreference,
} from "./preferences";
import {
  connectAccount,
  reconcile,
  watchOtherTabs,
  watchSystemMotion,
} from "./preferences-account";

type Mql = { matches: boolean; listeners: Set<() => void> };

/** A controllable `prefers-reduced-motion` media query. */
function mockSystem(reduce: boolean): { set: (reduce: boolean) => void } {
  const mql: Mql = { matches: reduce, listeners: new Set() };
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      get matches() {
        return mql.matches;
      },
      addEventListener: (_: string, l: () => void) => mql.listeners.add(l),
      removeEventListener: (_: string, l: () => void) => mql.listeners.delete(l),
    })),
  );
  return {
    set: (next) => {
      mql.matches = next;
      mql.listeners.forEach((l) => {
        l();
      });
    },
  };
}

/** localStorage that throws on every call, as Safari does with storage blocked. */
function blockStorage(): void {
  const fail = (): never => {
    throw new DOMException("blocked", "SecurityError");
  };
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(fail);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(fail);
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(fail);
}

const attr = (): string | null => document.documentElement.getAttribute(MOTION_ATTRIBUTE);
const saved = (): PreferenceSaver => vi.fn(async () => ({ ok: true as const, saved: true }));
const NO_CHOICE: AccountPreferences = { reduceMotion: null, soundOn: null };
/** The server's answer for one person's account, unless the test says whose. */
const connectAs = (
  account: AccountPreferences | "none" | "unknown",
  save: PreferenceSaver,
  owner = "tag-a",
): Promise<void> =>
  connectAccount(typeof account === "string" ? account : { ...account, owner }, save);

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.removeAttribute(MOTION_ATTRIBUTE);
  document.documentElement.classList.remove(RM_CLASS);
  resetPreferencesForTest();
  mockSystem(false);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("[P0-08] motion preference (device)", () => {
  it.each([
    ["system", false, false],
    ["system", true, true],
    ["reduce", false, true],
    ["full", true, false],
  ] as const)("pref=%s system=%s → reduced=%s", (pref, system, expected) => {
    expect(resolveReducedMotion(pref, system)).toBe(expected);
  });

  it("persists the choice and mirrors it to <html data-reduce-motion>", async () => {
    await setMotionPreference("reduce");
    expect(readMotionPreference()).toBe("reduce");
    expect(localStorage.getItem(STORAGE_KEYS.motion)).toBe("reduce");
    expect(attr()).toBe("true");
    expect(isReducedMotion()).toBe(true);

    await setMotionPreference("system");
    expect(localStorage.getItem(STORAGE_KEYS.motion)).toBeNull();
    expect(attr()).toBeNull();
    expect(isReducedMotion()).toBe(false);
  });

  it('"full" overrides a system that asks for reduced motion', async () => {
    mockSystem(true);
    await setMotionPreference("full");
    expect(attr()).toBe("false");
    expect(isReducedMotion()).toBe(false);
  });

  it("ignores a stored value it doesn't know", () => {
    localStorage.setItem(STORAGE_KEYS.motion, "sideways");
    expect(readMotionPreference()).toBe("system");
    applyMotionPreference();
    expect(attr()).toBeNull();
  });

  it("storage blocked: follows the system, no error, and a choice still applies to this page", async () => {
    mockSystem(true);
    blockStorage();
    expect(readMotionPreference()).toBe("system");
    expect(isReducedMotion()).toBe(true);
    expect(readSoundPreference()).toBe(true);

    await setMotionPreference("full");
    await setSoundPreference(false);
    expect(attr()).toBe("false");
    expect(isReducedMotion()).toBe(false);
    expect(readSoundPreference()).toBe(false);
  });
});

describe("[P0-08] sound preference (device)", () => {
  it("defaults to on and stores the choice", async () => {
    expect(readSoundPreference()).toBe(true);
    await setSoundPreference(false);
    expect(localStorage.getItem(STORAGE_KEYS.sound)).toBe("off");
    expect(readSoundPreference()).toBe(false);
    await setSoundPreference(true);
    expect(localStorage.getItem(STORAGE_KEYS.sound)).toBe("on");
  });
});

describe("[P0-08] pre-paint script", () => {
  const run = (): void => {
    // The script is our own constant; this is how the browser runs it from the inline <script>.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    (new Function(PREPAINT_SCRIPT) as () => void)();
  };

  it.each([
    ["reduce", "true"],
    ["full", "false"],
    [null, null],
    ["junk", null],
  ] as const)("stored %s → attribute %s", (stored, expected) => {
    if (stored) localStorage.setItem(STORAGE_KEYS.motion, stored);
    run();
    expect(attr()).toBe(expected);
  });

  it("agrees with applyMotionPreference for every stored value", () => {
    for (const stored of ["reduce", "full", "junk", null]) {
      localStorage.clear();
      if (stored) localStorage.setItem(STORAGE_KEYS.motion, stored);
      document.documentElement.removeAttribute(MOTION_ATTRIBUTE);
      run();
      const fromScript = attr();
      document.documentElement.removeAttribute(MOTION_ATTRIBUTE);
      applyMotionPreference();
      expect(attr()).toBe(fromScript);
    }
  });

  it("storage blocked: does nothing and does not throw", () => {
    blockStorage();
    expect(run).not.toThrow();
    expect(attr()).toBeNull();
  });

  it("cannot break out of its <script> element", () => {
    expect(PREPAINT_SCRIPT).not.toMatch(/<\/?script|<!--/i);
  });
});

describe("[PD-03] one reduced-motion signal: <html class=rm>", () => {
  const rm = (): boolean => document.documentElement.classList.contains(RM_CLASS);
  const run = (): void => {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    (new Function(PREPAINT_SCRIPT) as () => void)();
  };

  it("[PD-03] pre-paint and applyMotionPreference agree for every stored value × system setting", () => {
    for (const system of [false, true]) {
      for (const stored of ["reduce", "full", "junk", null]) {
        mockSystem(system);
        localStorage.clear();
        if (stored) localStorage.setItem(STORAGE_KEYS.motion, stored);
        document.documentElement.classList.remove(RM_CLASS);
        run();
        const fromScript = rm();
        document.documentElement.classList.remove(RM_CLASS);
        applyMotionPreference();
        expect(rm(), `stored=${String(stored)} system=${String(system)}`).toBe(fromScript);
        expect(rm()).toBe(isReducedMotion());
      }
    }
  });

  it("[PD-03] the user's choice and a system change mid-page both move the class", async () => {
    const system = mockSystem(false);
    const stop = watchSystemMotion();
    applyMotionPreference();
    expect(rm()).toBe(false);
    system.set(true);
    expect(rm()).toBe(true);
    await setMotionPreference("full");
    expect(rm()).toBe(false);
    await setMotionPreference("reduce");
    system.set(false);
    expect(rm()).toBe(true);
    stop();
    await setMotionPreference("system");
    system.set(true); // no longer watched
    expect(rm()).toBe(false);
  });

  // CI 50712707062 (fx.spec reduced motion, pixel7, 1 in 5): the watcher comes in the after-hydration chunk, which
  // can land after a system change (or, after a failed load, much later: P5-C close); it catches up as it starts.
  it("[PD-03] a system change before the watcher started is applied when it starts", () => {
    const system = mockSystem(false);
    applyMotionPreference();
    expect(rm()).toBe(false);
    system.set(true); // nobody watching yet
    expect(rm()).toBe(false);
    const stop = watchSystemMotion();
    expect(rm()).toBe(true);
    stop();
  });

  it("[PD-03] storage blocked: the pre-paint script still follows the system", () => {
    mockSystem(true);
    blockStorage();
    expect(run).not.toThrow();
    expect(rm()).toBe(true);
  });
});

describe("[P0-08] reconcile (device vs profile)", () => {
  const device = (
    reduceMotion: boolean | null,
    soundOn: boolean | null,
    sync: "synced" | "pending" | null = null,
  ) => ({ reduceMotion, soundOn, sync });

  it("fresh device takes the profile's choices", () => {
    expect(reconcile(device(null, null), { reduceMotion: true, soundOn: false })).toEqual({
      adopt: { reduceMotion: true, soundOn: false },
      push: false,
    });
  });

  it("signed-out choice is kept and saved when the profile has none", () => {
    expect(reconcile(device(true, false), NO_CHOICE)).toEqual({ adopt: null, push: true });
  });

  it("decides per setting: profile motion wins, device sound is saved", () => {
    expect(reconcile(device(true, false), { reduceMotion: false, soundOn: null })).toEqual({
      adopt: { reduceMotion: false, soundOn: false },
      push: true,
    });
  });

  it("nothing chosen anywhere: nothing to do", () => {
    expect(reconcile(device(null, null), NO_CHOICE)).toEqual({ adopt: null, push: false });
  });

  it("a synced device follows the profile back to 'no choice'", () => {
    expect(reconcile(device(true, false, "synced"), NO_CHOICE)).toEqual({
      adopt: NO_CHOICE,
      push: false,
    });
  });

  it("a synced device that already matches changes nothing", () => {
    expect(reconcile(device(true, null, "synced"), { reduceMotion: true, soundOn: null })).toEqual({
      adopt: null,
      push: false,
    });
  });

  it("an unsent change wins over the profile and is sent again", () => {
    expect(
      reconcile(device(false, true, "pending"), { reduceMotion: true, soundOn: false }),
    ).toEqual({ adopt: null, push: true });
  });
});

describe("[P0-08] profile sync", () => {
  it("a fresh device adopts the profile and marks itself synced, without saving", async () => {
    const save = saved();
    await connectAs({ reduceMotion: true, soundOn: false }, save);
    expect(attr()).toBe("true");
    expect(readMotionPreference()).toBe("reduce");
    expect(readSoundPreference()).toBe(false);
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("synced:tag-a");
    expect(save).not.toHaveBeenCalled();
  });

  it("a signed-out choice is saved to a profile that has none", async () => {
    await setMotionPreference("reduce");
    const save = saved();
    await connectAs(NO_CHOICE, save);
    expect(save).toHaveBeenCalledExactlyOnceWith({ reduceMotion: true, soundOn: null });
    expect(readMotionPreference()).toBe("reduce");
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("synced:tag-a");
  });

  it("a change while signed in is saved", async () => {
    const save = saved();
    await connectAs(NO_CHOICE, save);
    await setSoundPreference(false);
    expect(save).toHaveBeenLastCalledWith({ reduceMotion: null, soundOn: false });
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("synced:tag-a");
  });

  it.each([
    ["rejects (offline)", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["answers with an error (500)", () => Promise.resolve({ ok: false as const })],
  ])("save %s: the device keeps the choice and sends it on the next page load", async (_, impl) => {
    const failing: PreferenceSaver = vi.fn(impl);
    await connectAs(NO_CHOICE, failing);
    await setMotionPreference("reduce");
    expect(attr()).toBe("true");
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("pending:tag-a");

    // Next page load: the profile still has the old value; the device's unsent change wins.
    resetPreferencesForTest();
    const save = saved();
    await connectAs({ reduceMotion: false, soundOn: null }, save);
    expect(save).toHaveBeenCalledExactlyOnceWith({ reduceMotion: true, soundOn: null });
    expect(readMotionPreference()).toBe("reduce");
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("synced:tag-a");
  });

  it("an older save finishing after a newer change does not mark the device synced", async () => {
    let finishFirst: (v: { ok: true; saved: true }) => void = () => {};
    const save = vi
      .fn<PreferenceSaver>()
      .mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))
      .mockImplementationOnce(() => Promise.reject(new TypeError("offline")));
    await connectAs(NO_CHOICE, save);
    const first = setMotionPreference("reduce");
    await setMotionPreference("full"); // its save fails
    finishFirst({ ok: true, saved: true });
    await first;
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("pending:tag-a");
  });

  it.each([true, false])(
    "[P5-14] a save answered after the next person connected (profile: %s) leaves their marker and saver alone",
    async (profile) => {
      let finish: (v: { ok: true; saved: boolean }) => void = () => {};
      await connectAs(NO_CHOICE, () => new Promise((resolve) => (finish = resolve)));
      const first = setMotionPreference("reduce");
      const offline = vi.fn<PreferenceSaver>(() => Promise.reject(new TypeError("offline")));
      await connectAs({ reduceMotion: true, soundOn: null }, offline, "tag-b");
      await setMotionPreference("full");
      await setMotionPreference("reduce"); // the same values as the first person's save, still unsent
      expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("pending:tag-b");
      finish({ ok: true, saved: profile });
      await first;
      expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("pending:tag-b");
      await setMotionPreference("full");
      expect(offline).toHaveBeenCalledTimes(3);
    },
  );

  it("no customer profile (staff, admin): device-only, no error, no further saves", async () => {
    const save: PreferenceSaver = vi.fn(async () => ({ ok: true as const, saved: false }));
    await setMotionPreference("reduce");
    await connectAs(NO_CHOICE, save);
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBeNull();
    await setMotionPreference("full");
    expect(save).toHaveBeenCalledTimes(1);
    expect(readMotionPreference()).toBe("full");
  });

  it("signed out: nothing is saved and the device forgets it was synced", async () => {
    const save = saved();
    await connectAs({ reduceMotion: true, soundOn: null }, save);
    await connectAs("none", save);
    await setMotionPreference("full");
    expect(save).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBeNull();
    expect(readMotionPreference()).toBe("full"); // kept on the device
  });

  it("[P5-14] signed out: the last person's choices go, an unsent one too, and the next account gets its own", async () => {
    mockSystem(true);
    const save = saved();
    await connectAs({ reduceMotion: false, soundOn: false }, save);
    resetPreferencesForTest();
    await connectAs("unknown", save);
    await setMotionPreference("full"); // pending
    await connectAs("none", save);
    expect(localStorage.length).toBe(0);
    expect(readMotionPreference()).toBe("system");
    expect(isReducedMotion()).toBe(true); // the system's own setting still counts
    expect(attr()).toBeNull();
    expect(readSoundPreference()).toBe(true);
    await connectAs(NO_CHOICE, save);
    expect(save).not.toHaveBeenCalled();
  });

  it("[P5-14] a tab still open from the account before changes this page only, not what the next one's tabs save", async () => {
    await connectAs(NO_CHOICE, saved()); // A's tab
    // B signed in from another tab, which wrote B's choices and marker.
    localStorage.setItem(STORAGE_KEYS.motion, "full");
    localStorage.setItem(STORAGE_KEYS.sync, "synced:tag-b");
    await setMotionPreference("reduce");
    await setSoundPreference(false);
    expect(readMotionPreference()).toBe("reduce");
    expect(attr()).toBe("true");
    expect(readSoundPreference()).toBe(false);
    expect(localStorage.getItem(STORAGE_KEYS.motion)).toBe("full");
    expect(localStorage.getItem(STORAGE_KEYS.sound)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("synced:tag-b");
  });

  it.each(["pending", "synced"])(
    "[P5-14] another account signs in with no signed-out page between: it gets its own choices (%s)",
    async (state) => {
      await connectAs(NO_CHOICE, state === "synced" ? saved() : async () => ({ ok: false }));
      await setMotionPreference("reduce");
      await setSoundPreference(false);
      expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe(`${state}:tag-a`);
      resetPreferencesForTest();
      const save = saved();
      await connectAs({ reduceMotion: false, soundOn: null }, save, "tag-b");
      expect(save).not.toHaveBeenCalled();
      expect(readMotionPreference()).toBe("full");
      expect(localStorage.getItem(STORAGE_KEYS.sound)).toBeNull();
      expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("synced:tag-b");
    },
  );

  it("[P5-14] a stale tab's choice for this page only is not sent to the account it connects next", async () => {
    await connectAs(NO_CHOICE, saved());
    // Another tab: B signed in, chose "full" with sound on, and the save hasn't got through.
    localStorage.setItem(STORAGE_KEYS.motion, "full");
    localStorage.setItem(STORAGE_KEYS.sound, "on");
    localStorage.setItem(STORAGE_KEYS.sync, "pending:tag-b");
    await setMotionPreference("reduce");
    await setSoundPreference(false);
    const save = saved();
    await connectAs(NO_CHOICE, save, "tag-b");
    expect(save).toHaveBeenCalledExactlyOnceWith({ reduceMotion: false, soundOn: true });
    expect(readMotionPreference()).toBe("full");
    expect(readSoundPreference()).toBe(true);
  });

  it("[P5-14] nor after a signed-out answer in between", async () => {
    await connectAs(NO_CHOICE, saved());
    // Another tab: B signed in; this one keeps A's change to itself. Then B signed out, which cleared B's choices.
    localStorage.setItem(STORAGE_KEYS.sync, "synced:tag-b");
    await setMotionPreference("reduce");
    await setSoundPreference(false);
    localStorage.removeItem(STORAGE_KEYS.sync);
    await connectAs("none", saved());
    expect(readMotionPreference()).toBe("system");
    const save = saved();
    await connectAs(NO_CHOICE, save, "tag-c");
    expect(save).not.toHaveBeenCalled();
    expect(readMotionPreference()).toBe("system");
    expect(readSoundPreference()).toBe(true);
  });

  it("[P5-14] an unsent change keeps its owner through a page that can't read the profile", async () => {
    localStorage.setItem(STORAGE_KEYS.sync, "synced:tag-a");
    await connectAs("unknown", saved());
    await setSoundPreference(false);
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("pending:tag-a");
  });

  it("[P5-14] a marker from before owners had a tag still works, and gets one", async () => {
    localStorage.setItem(STORAGE_KEYS.motion, "reduce");
    localStorage.setItem(STORAGE_KEYS.sync, "pending");
    const save = saved();
    await connectAs(NO_CHOICE, save);
    expect(save).toHaveBeenCalledExactlyOnceWith({ reduceMotion: true, soundOn: null });
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("synced:tag-a");
    localStorage.setItem(STORAGE_KEYS.sync, "synced");
    await connectAs({ reduceMotion: false, soundOn: null }, save);
    expect(readMotionPreference()).toBe("full");
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("synced:tag-a");
  });

  it("[P5-14] signed out: a choice no profile ever held stays on the device", async () => {
    const save = saved();
    await setMotionPreference("reduce");
    await setSoundPreference(false);
    await connectAs("none", save);
    expect(readMotionPreference()).toBe("reduce");
    expect(readSoundPreference()).toBe(false);
  });

  it("a change made while the profile can't be reached is kept and sent on the next load", async () => {
    // The device follows a profile that says "reduce".
    const save = saved();
    await connectAs({ reduceMotion: true, soundOn: null }, save);
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("synced:tag-a");
    // Next page load: the profile can't be read (or ApplyPreferences has not mounted yet): no saver.
    resetPreferencesForTest();
    await connectAs("unknown", save);
    await setMotionPreference("full");
    expect(save).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("pending:tag-a");
    // The load after that: the device's newer choice wins over the profile's old one and is sent.
    resetPreferencesForTest();
    await connectAs({ reduceMotion: true, soundOn: null }, save);
    expect(readMotionPreference()).toBe("full");
    expect(save).toHaveBeenCalledExactlyOnceWith({ reduceMotion: false, soundOn: null });
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("synced:tag-a");
  });

  it("profile unreadable: nothing changes", async () => {
    await setMotionPreference("reduce");
    localStorage.setItem(STORAGE_KEYS.sync, "pending");
    const save = saved();
    await connectAs("unknown", save);
    expect(save).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEYS.sync)).toBe("pending");
    expect(readMotionPreference()).toBe("reduce");
  });
});

describe("[P0-08] hooks", () => {
  it("useMotionPreference follows the system while the choice is 'system'", () => {
    const system = mockSystem(false);
    const { result } = renderHook(() => useMotionPreference());
    expect(result.current).toMatchObject({ pref: "system", reduced: false });
    act(() => {
      system.set(true);
    });
    expect(result.current.reduced).toBe(true);
  });

  it("setPref updates every mounted hook, the attribute and storage", () => {
    const a = renderHook(() => useMotionPreference());
    const b = renderHook(() => useMotionPreference());
    act(() => {
      a.result.current.setPref("reduce");
    });
    expect(a.result.current).toMatchObject({ pref: "reduce", reduced: true });
    expect(b.result.current).toMatchObject({ pref: "reduce", reduced: true });
    expect(attr()).toBe("true");
    act(() => {
      b.result.current.setPref("system");
    });
    expect(a.result.current).toMatchObject({ pref: "system", reduced: false });
  });

  it("a change in another tab applies here (storage event)", () => {
    const stop = watchOtherTabs();
    const motion = renderHook(() => useMotionPreference());
    const sound = renderHook(() => useSoundPreference());
    act(() => {
      localStorage.setItem(STORAGE_KEYS.motion, "reduce");
      localStorage.setItem(STORAGE_KEYS.sound, "off");
      window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEYS.motion }));
    });
    expect(motion.result.current).toMatchObject({ pref: "reduce", reduced: true });
    expect(sound.result.current.on).toBe(false);
    expect(attr()).toBe("true");

    stop();
    act(() => {
      localStorage.removeItem(STORAGE_KEYS.motion);
      window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEYS.motion }));
    });
    expect(attr()).toBe("true"); // no longer watching
  });

  it("an unrelated storage key is ignored", () => {
    const stop = watchOtherTabs();
    const seen = vi.fn();
    const { result } = renderHook(() => {
      seen();
      return useMotionPreference();
    });
    const renders = seen.mock.calls.length;
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "moz_consent" }));
    });
    expect(seen.mock.calls.length).toBe(renders);
    expect(result.current.pref).toBe("system");
    stop();
  });

  it("useSoundPreference: on by default, setOn persists", () => {
    const { result } = renderHook(() => useSoundPreference());
    expect(result.current.on).toBe(true);
    act(() => {
      result.current.setOn(false);
    });
    expect(result.current.on).toBe(false);
    expect(localStorage.getItem(STORAGE_KEYS.sound)).toBe("off");
  });

  it("storage blocked: hooks work for the page and nothing throws", () => {
    blockStorage();
    const { result } = renderHook(() => useMotionPreference());
    expect(result.current.pref).toBe("system");
    act(() => {
      result.current.setPref("reduce");
    });
    expect(result.current).toMatchObject({ pref: "reduce", reduced: true });
  });
});
