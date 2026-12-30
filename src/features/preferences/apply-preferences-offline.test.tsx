// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AccountState, resetPreferencesForTest, STORAGE_KEYS } from "@/lib/preferences";
import { ApplyPreferences } from "./ApplyPreferences";

const { savePreferences, watching } = vi.hoisted(() => ({
  savePreferences: vi.fn(async () => ({ ok: true, data: { saved: true } })),
  watching: { started: 0 },
}));
vi.mock("./actions", () => ({ savePreferences }));
vi.mock("@/lib/a11y-watch", () => ({ watchA11y: () => (watching.started += 1) }));
vi.mock("@/lib/sound", () => ({ armSound: () => undefined }));

let online = true;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 50));
const keys = (): (string | null)[] =>
  Object.values(STORAGE_KEYS).map((k) => localStorage.getItem(k));

/** The page as it opens with no network, then the connection back. */
async function openOffline(account: AccountState, shell: boolean): Promise<void> {
  online = false;
  render(
    <main {...(shell ? { "data-offline-shell": "" } : {})}>
      <ApplyPreferences account={account} />
    </main>,
  );
  await settle();
  online = true;
  window.dispatchEvent(new Event("online"));
  // The lazy chunk can take longer than a settle on a busy machine; until it is here nothing below is proven.
  await vi.waitFor(() => {
    expect(watching.started).toBe(1);
  });
  await settle();
}

beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  localStorage.clear();
  resetPreferencesForTest();
  savePreferences.mockClear();
  localStorage.setItem(STORAGE_KEYS.motion, "reduce");
  localStorage.setItem(STORAGE_KEYS.sound, "off");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The worker keeps `/offline` as fetched without cookies, so its HTML says "none" to whoever is signed in. */
describe("[P5-14] the offline shell doesn't know who is signed in", () => {
  it.each(["pending", "synced", "pending:tag-a"])(
    "[P5-14] the connection back on the shell leaves the choices alone (%s)",
    async (marker) => {
      localStorage.setItem(STORAGE_KEYS.sync, marker);
      const before = keys();
      await openOffline("none", true);
      expect(keys()).toEqual(before);
      expect(savePreferences).not.toHaveBeenCalled();
      expect(watching.started).toBe(1); // the watchers run all the same
    },
  );

  it("[P5-14] any other page that says signed out clears an account's choices", async () => {
    localStorage.setItem(STORAGE_KEYS.sync, "pending");
    await openOffline("none", false);
    expect(keys()).toEqual([null, null, null]);
  });

  it("[P5-14] an account's own answer connects on the shell too (only a real session gives one)", async () => {
    localStorage.setItem(STORAGE_KEYS.sync, "pending:tag-a");
    await openOffline({ reduceMotion: null, soundOn: null, owner: "tag-a" }, true);
    expect(savePreferences).toHaveBeenCalledExactlyOnceWith({
      reduceMotion: true,
      soundOn: false,
      owner: "tag-a",
    });
  });
});

describe("[P5-14] a save names the account it is for", () => {
  it("[P5-14] refused by the server for another account: the change stays that account's, unsent", async () => {
    savePreferences.mockResolvedValueOnce({
      ok: true,
      data: { saved: false, other: true },
    } as never);
    localStorage.setItem(STORAGE_KEYS.sync, "pending:tag-a");
    const { connect } = await import("./after-hydration");
    connect({ reduceMotion: null, soundOn: null, owner: "tag-a" });
    await settle();
    expect(keys()).toEqual(["reduce", "off", "pending:tag-a"]);
  });
});

it("[P5-14] marks <html data-js> itself: a new <html> after an error page has no head script run", async () => {
  document.documentElement.removeAttribute("data-js");
  render(<ApplyPreferences account="unknown" />);
  expect(document.documentElement.hasAttribute("data-js")).toBe(true);
  await settle();
});
