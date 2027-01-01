// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CARD_CACHE, WALLET_CACHE } from "@/features/member-card/card-cache";
import { FEEDBACK_QUEUE_KEY } from "@/features/reviews/feedback-queue";
import { REVIEW_DRAFT_KEY } from "@/features/reviews/review-draft";
import { QUEUE_KEY } from "@/features/shop/request-queue";
import { DEMO_NOTICE_KEY } from "@/lib/demo-notice";
import { bestKey } from "@/lib/game/best";
import { pendingKey } from "@/lib/game/pending";
import { INSTALL_KEY } from "@/lib/install-mode";
import { ANDROID_APP_KEY } from "@/lib/install-prepaint";
import { gateStorageKey } from "@/lib/motion/gilded-gate";
import { pourSeenKey } from "@/lib/motion/ingot";
import { TIER_OVERRIDE_KEY } from "@/lib/motion/tier";
import { STORAGE_KEYS } from "@/lib/preferences";
import { OFFERS_ASK_KEY, offersAskKey, PUSH_ASK_KEY } from "@/lib/push-support";
import { clearAccountDataOnDevice } from "./clear-device";

/**
 * P5-14 (P5-01 security review LOW 2): everything the app writes to this device's storage, against what a sign-out or
 * an account deletion clears. A key or cache that isn't listed here fails, so storage added later is decided on:
 * `cleared` when it holds or names anything of an account, `kept` (with its reason) when it is the device's.
 */
type Entry = {
  key: string;
  in: "local" | "session";
  /** The file that writes it. */
  file: string;
} & ({ on: "cleared" } | { on: "kept"; why: string });

const LEDGER: readonly Entry[] = [
  { key: QUEUE_KEY, in: "local", file: "features/shop/request-queue.ts", on: "cleared" },
  {
    key: FEEDBACK_QUEUE_KEY,
    in: "local",
    file: "features/reviews/feedback-queue.ts",
    on: "cleared",
  },
  { key: REVIEW_DRAFT_KEY, in: "local", file: "features/reviews/review-draft.ts", on: "cleared" },
  { key: bestKey("user-1"), in: "local", file: "lib/game/best.ts", on: "cleared" },
  { key: pendingKey("user-1"), in: "local", file: "lib/game/pending.ts", on: "cleared" },
  {
    key: pourSeenKey("shop-1"),
    in: "session",
    file: "components/motion/IngotPour.tsx",
    on: "cleared",
  },
  ...Object.values(STORAGE_KEYS).map((key) => ({
    key,
    in: "local" as const,
    file: "lib/preferences.ts",
    on: "kept" as const,
    why: "how this device plays sound and motion; they go when they followed a profile (next test)",
  })),
  {
    key: INSTALL_KEY,
    in: "local",
    file: "features/install/store.ts",
    on: "kept",
    why: "the install chip was dismissed or used on this device",
  },
  {
    key: ANDROID_APP_KEY,
    in: "session",
    file: "lib/install-prepaint.ts",
    on: "kept",
    why: "this tab is our Android app",
  },
  {
    key: PUSH_ASK_KEY,
    in: "local",
    file: "features/notifications/PushExplainer.tsx",
    on: "kept",
    why: "the notifications card was dismissed on this device",
  },
  {
    key: OFFERS_ASK_KEY,
    in: "local",
    file: "features/notifications/WalletOffersPrompt.tsx",
    on: "kept",
    why: "the Wallet's offers card was dismissed on this device",
  },
  {
    key: offersAskKey("shop-1"),
    in: "local",
    file: "features/notifications/ShopOffersPrompt.tsx",
    on: "cleared",
  },
  {
    key: "umami.disabled",
    in: "local",
    file: "features/consent/CookieNotice.tsx",
    on: "kept",
    why: "this device's analytics choice, as its consent cookie",
  },
  {
    key: DEMO_NOTICE_KEY,
    in: "local",
    file: "lib/demo-notice.ts",
    on: "kept",
    why: "the demo notice was read on this device",
  },
  {
    key: TIER_OVERRIDE_KEY,
    in: "session",
    file: "lib/motion/tier.ts",
    on: "kept",
    why: "the motion level tried in this tab (/dev/motion)",
  },
  {
    key: gateStorageKey("shop-1"),
    in: "session",
    file: "lib/motion/gilded-gate.ts",
    on: "kept",
    why: "a public shop page's intro played in this tab, signed in or not",
  },
];

/** The service worker's caches (public/sw.js). */
const CACHES: Record<string, "cleared" | "kept"> = {
  [CARD_CACHE]: "cleared",
  [WALLET_CACHE]: "cleared",
  "moz-images-v1": "cleared", // the photos show which shops someone uses
  "moz-shell-v2": "kept", // the offline page and its files, the same for everyone
  "moz-shell-next": "kept",
};

/** Names that start like ours but aren't storage: window events, a cookie, element ids, file names, the worker's push tag. */
const NOT_STORAGE = new Set([
  "moz-active-shop", // cookie: ends with the session on the server's sign-out answer
  "moz-country", // cookie: the country last tapped on /offers, a code and nothing about the person; stays, like the consent choice
  "moz:redemption-hint",
  "moz:request-rejected",
  "moz:request-queue-flush",
  "moz:request-queue",
  "moz:celebration-claim",
  "moz:consent-changed",
  "moz:push-changed",
  "moz:offers-accepted",
  "moz:rate-visit",
  "moz:feedback-queued",
  "moz:feedback-sent",
  "moz:cookie-settings",
  "moz-push",
  "moz-generic",
  "moz-say",
  "moz-rewards",
  "moz-rewards-${",
  "moz-rewards-poster-a5.pdf",
  "moz-rewards-table-tent-a5.pdf",
  "moz-rewards-my-data-${",
  "moz.co.uk",
]);

const SRC = path.join(process.cwd(), "src");
/** Browser code: no tests, no server code, no `/dev` pages (not served in production). */
const sources = new Map(
  readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/^server\/|\/dev\//.test(f))
    .map((f) => [f, readFileSync(path.join(SRC, f), "utf8")] as const),
);
const worker = readFileSync(path.join(process.cwd(), "public/sw.js"), "utf8");

const storeOf = (e: Entry): Storage =>
  e.in === "local" ? window.localStorage : window.sessionStorage;

const deleted: string[] = [];
beforeEach(() => {
  deleted.length = 0;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("caches", {
    delete: (name: string) => {
      deleted.push(name);
      return Promise.resolve(true);
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("[P5-14] what a sign-out leaves on this device", () => {
  it("clears every key and cache of an account, and keeps the device's own", async () => {
    for (const e of LEDGER) storeOf(e).setItem(e.key, "1");
    await clearAccountDataOnDevice();
    for (const e of LEDGER) {
      expect(storeOf(e).getItem(e.key), e.key).toBe(e.on === "cleared" ? null : "1");
    }
    expect(deleted.sort()).toEqual(
      Object.keys(CACHES)
        .filter((name) => CACHES[name] === "cleared")
        .sort(),
    );
  });

  it.each(["synced", "pending", "synced:tag"])(
    "[P5-14] the account's sound and motion go (%s)",
    async (sync) => {
      window.localStorage.setItem(STORAGE_KEYS.motion, "reduce");
      window.localStorage.setItem(STORAGE_KEYS.sound, "off");
      window.localStorage.setItem(STORAGE_KEYS.sync, sync);
      await clearAccountDataOnDevice();
      for (const key of Object.values(STORAGE_KEYS))
        expect(window.localStorage.getItem(key), key).toBeNull();
    },
  );

  it("only the listed files write to storage", () => {
    const writers = [...sources]
      .filter(([, text]) =>
        /\bsetItem\(|\bindexedDB\b|\bcaches\.open\(|\bnavigator\.storage\b/.test(text),
      )
      .map(([file]) => file);
    expect(writers.sort()).toEqual([...new Set(LEDGER.map((e) => e.file))].sort());
  });

  it("every name of ours in browser code is a listed key, a listed cache or known not to be storage", () => {
    const listed = (name: string): boolean =>
      NOT_STORAGE.has(name) ||
      name in CACHES ||
      LEDGER.some((e) =>
        name.endsWith("${") ? e.key.startsWith(name.slice(0, -2)) : e.key === name,
      );
    const unknown = [...sources, ["sw.js", worker] as const].flatMap(([file, text]) =>
      [...text.matchAll(/["'`](moz[.:-](?:[\w.:-]|\$\{)*)/g)]
        .map((m) => (m[1] ?? "").replace(/\$\{.*$/, "${"))
        .filter((name) => !listed(name))
        .map((name) => `${file}: ${name}`),
    );
    expect(unknown).toEqual([]);
  });

  it("the worker's caches are the listed ones, and it drops the same personal ones", () => {
    const names: Record<string, string> = Object.fromEntries(
      [...worker.matchAll(/^const (\w+_CACHE) = "([^"]+)";/gm)].map((m) => [
        m[1] ?? "",
        m[2] ?? "",
      ]),
    );
    expect(Object.values(names).sort()).toEqual(Object.keys(CACHES).sort());
    const personal = /^const PERSONAL_CACHES = \[([^\]]+)\];/m.exec(worker)?.[1] ?? "";
    expect(personal.split(",").map((c) => names[c.trim()])).toEqual(
      Object.keys(CACHES).filter((name) => CACHES[name] === "cleared"),
    );
  });
});
