import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

/**
 * P3-07 (security design MUST 13): the service worker's push and click handlers, run from `public/sw.js` itself in a
 * sandbox with a fake worker global (no browser needed). The browser half (a real push on a phone) is H-task.
 */
const ORIGIN = "https://moz.test";
const SOURCE = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");

type Listener = (event: unknown) => void;

function loadWorker() {
  const listeners = new Map<string, Listener>();
  const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
  const opened: string[] = [];
  const unsubscribe = vi.fn(() => Promise.resolve(true));
  const windows: Array<{ url: string; focus: ReturnType<typeof vi.fn> }> = [];
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    skipWaiting: () => Promise.resolve(),
    navigator: { onLine: true },
    registration: {
      showNotification: (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
        return Promise.resolve();
      },
      pushManager: { getSubscription: () => Promise.resolve({ unsubscribe }) },
    },
    clients: {
      matchAll: () => Promise.resolve(windows),
      openWindow: (url: string) => {
        opened.push(url);
        return Promise.resolve(null);
      },
      claim: () => Promise.resolve(),
    },
  };
  const caches = { delete: () => Promise.resolve(true), keys: () => Promise.resolve([]) };
  const context: Record<string, unknown> = {
    self,
    caches,
    URL,
    fetch: () => Promise.reject(new Error("offline")),
  };
  runInNewContext(SOURCE, context);
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    const waits: Promise<unknown>[] = [];
    listeners.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  const clickTarget = context.clickTarget as (path: unknown, origin: string) => string;
  return { dispatch, shown, opened, unsubscribe, windows, clickTarget };
}

const pushData = (value: unknown) => ({
  json: () => (typeof value === "string" ? JSON.parse(value) : value) as unknown,
});

describe("[P3-07] service worker push handler (MUST 13)", () => {
  it("shows the message with fixed icons and tag = notification id; no image or actions from the payload", async () => {
    const w = loadWorker();
    await w.dispatch("push", {
      data: pushData({
        v: 1,
        id: "n-1",
        title: "Points added",
        body: "Brew & Bloom added 120 gold.",
        path: "/shops/s1",
        image: "https://evil.example/x.png",
        icon: "https://evil.example/i.png",
        actions: [{ action: "x", title: "x", icon: "https://evil.example" }],
      }),
    });
    expect(w.shown).toEqual([
      {
        title: "Points added",
        options: {
          body: "Brew & Bloom added 120 gold.",
          icon: "/icons/icon-192.png",
          badge: "/icons/badge-96.png",
          tag: "n-1",
          data: { path: "/shops/s1" },
        },
      },
    ]);
  });

  it.each([
    ["not JSON", { json: () => JSON.parse("{oops") as unknown }],
    ["no data", null],
    ["wrong shape", pushData({ title: 5, body: null })],
    ["empty title", pushData({ id: "n", title: "", body: "b" })],
  ])("%s → the generic notification, never none", async (_label, data) => {
    const w = loadWorker();
    await w.dispatch("push", { data });
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]).toMatchObject({
      title: "Moz Rewards",
      options: { tag: "moz-generic", data: { path: "/notifications" } },
    });
  });

  it("signed-out also ends this browser's push subscription", async () => {
    const w = loadWorker();
    await w.dispatch("message", { data: { type: "signed-out" }, ports: [] });
    expect(w.unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe("[P5-14] the badge Android draws in the status bar", () => {
  // Android keeps only a badge's transparency and paints the rest white: an opaque picture is a white square.
  it("is a white shape on nothing, and the big icon is not used for it", async () => {
    const file = /^const PUSH_BADGE = "(\/icons\/[a-z0-9-]+\.png)";$/m.exec(SOURCE)?.[1] ?? "";
    const picture = sharp(join(process.cwd(), "public", file));
    expect(await picture.metadata()).toMatchObject({
      format: "png",
      width: 96,
      height: 96,
      hasAlpha: true,
    });
    const { data } = await picture.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let clear = 0;
    let solid = 0;
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3] ?? 0;
      if (alpha === 0) clear += 1;
      else if (alpha === 255) solid += 1;
      if (alpha > 0) expect([...data.subarray(i, i + 3)]).toEqual([255, 255, 255]);
    }
    const all = 96 * 96;
    expect(data[3], "the corner").toBe(0);
    expect(clear / all).toBeGreaterThan(0.3);
    expect(solid / all).toBeGreaterThan(0.15);
  });
});

describe("[P3-07] notification click opens same-origin paths only (MUST 13)", () => {
  it.each([
    ["/shops/s1#feedback-f1", `${ORIGIN}/shops/s1#feedback-f1`],
    ["/offers/o1?from=push", `${ORIGIN}/offers/o1?from=push`],
    ["//evil.example/x", `${ORIGIN}/notifications`],
    ["/\\evil.example", `${ORIGIN}/notifications`],
    ["https://evil.example", `${ORIGIN}/notifications`],
    ["javascript:alert(1)", `${ORIGIN}/notifications`],
    ["offers/o1", `${ORIGIN}/notifications`],
    [undefined, `${ORIGIN}/notifications`],
    [42, `${ORIGIN}/notifications`],
  ])("%s → %s", (path, want) => {
    expect(loadWorker().clickTarget(path, ORIGIN)).toBe(want);
  });

  it("a click opens the target, or focuses a window already on it", async () => {
    const w = loadWorker();
    const close = vi.fn();
    await w.dispatch("notificationclick", {
      notification: { close, data: { path: "//evil.example" } },
    });
    expect(close).toHaveBeenCalled();
    expect(w.opened).toEqual([`${ORIGIN}/notifications`]);

    const focus = vi.fn(() => Promise.resolve());
    w.windows.push({ url: `${ORIGIN}/offers/o1`, focus });
    await w.dispatch("notificationclick", {
      notification: { close, data: { path: "/offers/o1" } },
    });
    expect(focus).toHaveBeenCalled();
    expect(w.opened).toHaveLength(1);
  });
});
