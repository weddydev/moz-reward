import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base64UrlToBytes } from "@/lib/push-support";

/**
 * P3-07 step C review #1 and #5: the browser half of re-binding and of a VAPID key change. A load's re-bind only
 * re-binds the signed-in user's own device (`rebind: true`); a browser the server doesn't hold for them is turned off,
 * never moved. A key change makes the server forget the old endpoint (a press) or replace it (a re-bind).
 */
const KEY = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString("base64url");
const OLD_KEY = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString("base64url");

const actions = vi.hoisted(() => ({
  calls: [] as Array<[string, unknown]>,
  subscribed: true,
  answer: "ok",
  restorable: false,
  restore: "ok",
}));
vi.mock("./push-actions", () => ({
  subscribePush: (input: unknown) => {
    actions.calls.push(["subscribe", input]);
    if (actions.answer === "down") return Promise.reject(new TypeError("Failed to fetch"));
    if (actions.answer === "second-step")
      return Promise.resolve({ ok: false, error: { code: "MFA_REQUIRED", message: "two-step" } });
    if (actions.answer === "refused")
      return Promise.resolve({ ok: false, error: { code: "RATE_LIMITED", message: "no" } });
    return Promise.resolve({ ok: true, data: { subscribed: actions.subscribed, dropped: 0 } });
  },
  pushRestorable: () => {
    actions.calls.push(["restorable", {}]);
    return Promise.resolve({ ok: true, data: { restorable: actions.restorable } });
  },
  restorePush: (input: unknown) => {
    actions.calls.push(["restore", input]);
    if (actions.restore === "down") return Promise.reject(new TypeError("Failed to fetch"));
    return Promise.resolve(
      actions.restore === "ok"
        ? { ok: true, data: { restored: true } }
        : { ok: false, error: { code: "CONFLICT", message: "no" } },
    );
  },
  unsubscribePush: (input: unknown) => {
    actions.calls.push(["unsubscribe", input]);
    return Promise.resolve({ ok: true, data: { removed: true } });
  },
}));
vi.mock("@/lib/env", () => ({ clientEnv: { NEXT_PUBLIC_VAPID_PUBLIC_KEY: KEY } }));

const keys = {
  p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url"),
  auth: Buffer.alloc(16, 2).toString("base64url"),
};

function browserSub(endpoint: string, key: string) {
  const sub = {
    endpoint,
    options: { applicationServerKey: base64UrlToBytes(key).buffer },
    toJSON: () => ({ endpoint, keys }),
    unsubscribe: vi.fn(() => {
      actions.calls.push(["browser-unsubscribe", endpoint]);
      return Promise.resolve(true);
    }),
  };
  return sub;
}

let current: ReturnType<typeof browserSub> | null = null;
const pushManager = {
  getSubscription: () => Promise.resolve(current),
  subscribe: vi.fn(() => {
    current = browserSub("https://fcm.googleapis.com/fcm/send/new", KEY);
    return Promise.resolve(current);
  }),
};

beforeEach(() => {
  actions.calls.length = 0;
  actions.subscribed = true;
  actions.answer = "ok";
  actions.restorable = false;
  actions.restore = "ok";
  current = null;
  vi.stubEnv("NODE_ENV", "production");
  const registration = { pushManager };
  vi.stubGlobal("Notification", {
    permission: "granted",
    requestPermission: () => Promise.resolve("granted"),
  });
  vi.stubGlobal("window", {
    PushManager: function PushManager() {},
    Notification: globalThis.Notification,
    matchMedia: () => ({ matches: false }),
    dispatchEvent: (e: Event) => actions.calls.push(["event", e.type]),
  });
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Linux; Android 15)",
    serviceWorker: {
      getRegistration: () => Promise.resolve(registration),
      register: () => Promise.resolve(registration),
      ready: Promise.resolve(registration),
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const OLD = "https://fcm.googleapis.com/fcm/send/old";

describe("[P3-07] push re-bind and key change in the browser (step C review #1, #5)", () => {
  it("a load re-binds with rebind: true; a device the server holds for this user stays on", async () => {
    const { rebindPush } = await import("./push-client");
    current = browserSub(OLD, KEY);
    await rebindPush();
    expect(actions.calls).toEqual([["subscribe", { endpoint: OLD, keys, rebind: true }]]);
  });

  it("a device last subscribed by someone else: not moved, the browser's subscription is dropped", async () => {
    const { rebindPush } = await import("./push-client");
    current = browserSub(OLD, KEY);
    actions.subscribed = false;
    await rebindPush();
    expect(actions.calls).toEqual([
      ["subscribe", { endpoint: OLD, keys, rebind: true }],
      ["browser-unsubscribe", OLD],
      ["event", "moz:push-changed"],
    ]);
  });

  it("a key change on load: the new subscription replaces the old row (previousEndpoint)", async () => {
    const { rebindPush } = await import("./push-client");
    current = browserSub(OLD, OLD_KEY);
    await rebindPush();
    expect(actions.calls).toEqual([
      ["browser-unsubscribe", OLD],
      [
        "subscribe",
        {
          endpoint: "https://fcm.googleapis.com/fcm/send/new",
          keys,
          rebind: true,
          previousEndpoint: OLD,
        },
      ],
    ]);
  });

  it("a key change on a press: the server forgets the old endpoint before the browser drops it", async () => {
    const { turnOnPush } = await import("./push-client");
    current = browserSub(OLD, OLD_KEY);
    expect(await turnOnPush()).toEqual({ ok: true });
    expect(actions.calls).toEqual([
      ["unsubscribe", { endpoint: OLD }],
      ["browser-unsubscribe", OLD],
      ["subscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/new", keys }],
    ]);
  });
});

describe("[P5-13] a re-bind says whether this browser's push is settled (a phone that changed hands)", () => {
  it.each([
    ["the signed-in user's own", true],
    ["someone else's: dropped", false],
  ])("[P5-13] the server answers, %s", async (_what, subscribed) => {
    const { rebindPush } = await import("./push-client");
    current = browserSub(OLD, KEY);
    actions.subscribed = subscribed;
    expect(await rebindPush()).toBe(true);
    expect(current.unsubscribe).toHaveBeenCalledTimes(subscribed ? 0 : 1);
  });

  it.each(["refused", "down"])(
    "[P5-13] no answer (%s): not settled, the subscription is still there",
    async (how) => {
      const { rebindPush } = await import("./push-client");
      current = browserSub(OLD, KEY);
      actions.answer = how;
      expect(await rebindPush()).toBe(false);
      expect(current.unsubscribe).not.toHaveBeenCalled();
    },
  );

  it("[P5-14] refused for an open second step: whoever's it was, the browser drops it (never the last person's pushes)", async () => {
    const { rebindPush } = await import("./push-client");
    current = browserSub(OLD, KEY);
    actions.answer = "second-step";
    expect(await rebindPush()).toBe(true);
    expect(actions.calls).toEqual([
      ["subscribe", { endpoint: OLD, keys, rebind: true }],
      ["browser-unsubscribe", OLD],
      ["event", "moz:push-changed"],
    ]);
    // The browser couldn't drop it: not settled.
    current = browserSub(OLD, KEY);
    current.unsubscribe.mockResolvedValueOnce(false);
    expect(await rebindPush()).toBe(false);
  });

  it("[P5-14] a press refused for an open second step leaves no subscription behind; a rate limit keeps it", async () => {
    const { turnOnPush } = await import("./push-client");
    actions.answer = "second-step";
    expect(await turnOnPush()).toEqual({ ok: false, state: "off", message: "two-step" });
    expect(actions.calls.at(-1)).toEqual([
      "browser-unsubscribe",
      "https://fcm.googleapis.com/fcm/send/new",
    ]);
    current = browserSub(OLD, KEY);
    actions.answer = "refused";
    expect(await turnOnPush()).toMatchObject({ ok: false });
    expect(current.unsubscribe).not.toHaveBeenCalled();
  });

  it("[P5-13] no subscription, or no permission: nothing can ring", async () => {
    const { rebindPush } = await import("./push-client");
    expect(await rebindPush()).toBe(true);
    vi.stubGlobal("Notification", { permission: "default" });
    expect(await rebindPush()).toBe(true);
  });
});

const NEW = "https://fcm.googleapis.com/fcm/send/new";

describe("[P5-02] push after the phone cleared the site's storage", () => {
  it("[P5-02] on in this session before: subscribed again, with no prompt", async () => {
    const ask = vi.fn();
    vi.stubGlobal("Notification", { permission: "granted", requestPermission: ask });
    const { rebindPush } = await import("./push-client");
    actions.restorable = true;
    await rebindPush();
    expect(actions.calls).toEqual([
      ["restorable", {}],
      ["restore", { endpoint: NEW, keys }],
      ["event", "moz:push-changed"],
    ]);
    expect(current).not.toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it("[P5-02] not on in this session: the browser never subscribes", async () => {
    const { rebindPush } = await import("./push-client");
    await rebindPush();
    expect(actions.calls).toEqual([["restorable", {}]]);
    expect(current).toBeNull();
  });

  it.each(["refused", "down"] as const)(
    "[P5-02] the server %s: the browser's new subscription is dropped",
    async (how) => {
      const { rebindPush } = await import("./push-client");
      actions.restorable = true;
      actions.restore = how;
      await rebindPush();
      expect(actions.calls.slice(-2)).toEqual([
        ["browser-unsubscribe", NEW],
        ["event", "moz:push-changed"],
      ]);
    },
  );

  it("[P5-02] no permission: nothing is asked of the server", async () => {
    vi.stubGlobal("Notification", { permission: "default" });
    const { rebindPush } = await import("./push-client");
    actions.restorable = true;
    await rebindPush();
    expect(actions.calls).toEqual([]);
  });

  it("[P5-02] turning off without a browser subscription still tells the server", async () => {
    const { turnOffPush } = await import("./push-client");
    expect(await turnOffPush()).toEqual({ ok: true, message: "" });
    expect(actions.calls).toEqual([["unsubscribe", {}]]);
  });

  it("[P5-02] a worker that never gets ready ends in a message, not a spinner", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("navigator", {
        userAgent: "Mozilla/5.0 (Linux; Android 15)",
        serviceWorker: {
          getRegistration: () => Promise.resolve(undefined),
          register: () => Promise.resolve({}),
          ready: new Promise(() => undefined),
        },
      });
      const { turnOnPush, READY_TIMEOUT_MS } = await import("./push-client");
      const result = turnOnPush();
      await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
      expect(await result).toMatchObject({ ok: false, state: "off" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("[P5-02] inside an Android WebView the state says so", async () => {
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 8 Build/AP3A; wv) AppleWebKit/537.36",
    });
    const { readPushState } = await import("./push-client");
    expect(await readPushState()).toBe("webview");
  });
});
