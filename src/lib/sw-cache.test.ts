import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

/**
 * P5-02 (plan docs/plans/p5-02.md §5): the service worker's caches, snapshots and update rules, run from `public/sw.js`
 * itself in a sandbox with an in-memory Cache API. P5-14: a phone that refuses a delete, and the notifications already
 * showing. The browser half is tests/e2e/pwa.spec.ts.
 */
const ORIGIN = "https://moz.test";
const SOURCE = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
const CARD = "/api/me/member-qr";
const WALLET = "/api/me/wallet-snapshot";
const DAY = 24 * 60 * 60_000;

/** A response as the network gives it: same-origin ("basic"), also once cloned. */
class NetResponse extends Response {
  constructor(
    body: BodyInit | null,
    init?: ResponseInit,
    private readonly as: ResponseType = "basic",
  ) {
    super(body, init);
  }
  override get type(): ResponseType {
    return this.as;
  }
  override clone(): Response {
    const copy = super.clone();
    return new NetResponse(copy.body, { status: this.status, headers: this.headers }, this.as);
  }
}

const abs = (key: string | Request): string =>
  new URL(typeof key === "string" ? key : key.url, ORIGIN).href;

class FakeCache {
  store = new Map<string, Response>();
  /** Set: the phone also refuses to delete a single entry of it (P5-14). */
  frozen = false;
  match(key: string | Request) {
    return Promise.resolve(this.store.get(abs(key))?.clone());
  }
  put(key: string | Request, res: Response) {
    this.store.delete(abs(key));
    this.store.set(abs(key), res);
    return Promise.resolve();
  }
  keys() {
    return Promise.resolve([...this.store.keys()].map((url) => ({ url })));
  }
  delete(key: string | { url: string }) {
    if (this.frozen) return Promise.reject(new DOMException("storage", "UnknownError"));
    return Promise.resolve(this.store.delete(typeof key === "string" ? abs(key) : key.url));
  }
}

type Net = (path: string, init: RequestInit | undefined) => Response | Promise<Response>;

const PAGE =
  '<html><link href="/_next/static/a.css"><script src="/_next/static/a.js"></script></html>';
const FILES: Record<string, () => Response> = {
  "/offline": () => new NetResponse(PAGE, { headers: { "content-type": "text/html" } }),
  "/_next/static/a.css": () => new NetResponse("@font-face{src:url(media/f.woff2)}"),
  "/_next/static/media/f.woff2": () => new NetResponse("font"),
  "/_next/static/a.js": () => new NetResponse("js"),
};
const site: Net = (path) =>
  FILES[path]?.() ??
  (path.startsWith("/api/") ? new NetResponse("{}", { status: 404 }) : new NetResponse("file"));

function worker(
  opts: { net?: Net; active?: boolean; from?: Map<string, FakeCache>; oldBrowser?: boolean } = {},
) {
  const net = { current: opts.net ?? site };
  const listeners = new Map<string, (event: unknown) => void>();
  const all = opts.from ?? new Map<string, FakeCache>();
  const clock = { now: Date.UTC(2026, 11, 15, 12) };
  const skipWaiting = vi.fn(() => Promise.resolve());
  const unsubscribe = vi.fn(() => Promise.resolve(true));
  const fetched: Array<{ path: string; init: RequestInit | undefined }> = [];
  /** Caches whose delete the phone refuses (P5-14). */
  const stuck = new Set<string>();
  /** The notifications showing now. */
  const showing: string[] = [];
  const shown = {
    read: () =>
      Promise.resolve(
        showing.map((tag) => ({ close: () => void showing.splice(showing.indexOf(tag), 1) })),
      ),
  };
  const caches = {
    open: (name: string) => {
      const cache = all.get(name) ?? new FakeCache();
      all.set(name, cache);
      return Promise.resolve(cache);
    },
    has: (name: string) => Promise.resolve(all.has(name)),
    delete: (name: string) =>
      stuck.has(name)
        ? Promise.reject(new DOMException("storage", "UnknownError"))
        : Promise.resolve(all.delete(name)),
    keys: () => Promise.resolve([...all.keys()]),
    match: (key: string | Request, { cacheName }: { cacheName: string }) =>
      all.get(cacheName)?.match(key) ?? Promise.resolve(undefined),
  };
  const fakeDate = { now: () => clock.now };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
    skipWaiting,
    navigator: { onLine: true },
    registration: {
      active: opts.active ? {} : null,
      waiting: null as { postMessage: (data: unknown) => void } | null,
      installing: null as { postMessage: (data: unknown) => void } | null,
      pushManager: { getSubscription: () => Promise.resolve({ unsubscribe }) },
      ...(opts.oldBrowser ? {} : { getNotifications: () => shown.read() }),
    },
    clients: {
      claim: () => Promise.resolve(),
      get: (id: string) =>
        Promise.resolve(
          id === "tab" ? { postMessage: (data: unknown) => void told.push(data) } : undefined,
        ),
    },
  };
  /** What the tab with the id "tab" was told. */
  const told: unknown[] = [];
  runInNewContext(SOURCE, {
    self,
    caches,
    URL,
    Headers,
    Response: NetResponse,
    Date: fakeDate,
    fetch: async (input: string | Request, init?: RequestInit) => {
      const url = new URL(abs(input));
      fetched.push({ path: url.pathname + url.search, init });
      return net.current(url.pathname + url.search, init);
    },
  });

  /** Runs an event to the end of everything it asked the worker to wait for. */
  const dispatch = async (type: string, event: Record<string, unknown> = {}) => {
    const waits: Promise<unknown>[] = [];
    let answer: Promise<Response> | undefined;
    listeners.get(type)?.({
      ...event,
      waitUntil: (p: Promise<unknown>) => waits.push(p),
      respondWith: (p: Promise<Response>) => {
        answer = p;
      },
    });
    const res = answer ? await answer : undefined;
    // A wait may add another (a photo kept behind the answer).
    for (let done = 0; done < waits.length; done++) await waits[done];
    return res;
  };
  const get = (path: string, extra: Record<string, unknown> = {}) =>
    dispatch("fetch", { request: { method: "GET", url: ORIGIN + path, mode: "cors", ...extra } });
  /** Posts a page's message; gives the worker's answers to it. */
  const post = async (data: unknown) => {
    const answers: unknown[] = [];
    await dispatch("message", {
      data,
      ports: [{ postMessage: (a: unknown) => void answers.push({ ...(a as object) }) }],
    });
    return answers;
  };
  const names = () => [...all.keys()].sort();
  const paths = (name: string) =>
    [...(all.get(name)?.store.keys() ?? [])].map((u) => u.slice(ORIGIN.length)).sort();
  return {
    all,
    clock,
    dispatch,
    get,
    post,
    names,
    paths,
    net,
    fetched,
    skipWaiting,
    unsubscribe,
    stuck,
    showing,
    shown,
    told,
    registration: self.registration,
  };
}

const snapshot = (owner: string, now: number, extra: Record<string, unknown> = {}) =>
  new NetResponse(JSON.stringify({ owner, serverNow: now, cacheUntil: now + DAY, ...extra }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

describe("[P5-02] the offline shell installs whole or not at all", () => {
  it("[P5-02] install, then activate: the page, its files, fonts, manifest and icons", async () => {
    const w = worker();
    await w.dispatch("install");
    expect(w.names()).toEqual(["moz-shell-next"]);
    expect(w.skipWaiting).not.toHaveBeenCalled();
    await w.dispatch("activate");
    expect(w.names()).toEqual(["moz-shell-v2"]);
    expect(w.paths("moz-shell-v2")).toEqual([
      "/_next/static/a.css",
      "/_next/static/a.js",
      "/_next/static/media/f.woff2",
      "/icons/icon-192.png",
      "/icons/icon-512.png",
      "/manifest.webmanifest",
      "/offline",
    ]);
    // The page is always asked for signed out; its public files go as a page's would (staging's login).
    expect(w.fetched.find((f) => f.path === "/offline")?.init?.credentials).toBe("omit");
    expect(w.fetched.find((f) => f.path === "/_next/static/a.js")?.init?.credentials).toBe(
      "same-origin",
    );
  });

  it("[P5-02] a missing file fails an update; the working version's shell is untouched", async () => {
    const old = worker();
    await old.dispatch("install");
    await old.dispatch("activate");
    const before = old.paths("moz-shell-v2");
    const next = worker({
      from: old.all,
      active: true,
      net: (path, init) =>
        path === "/_next/static/a.js" ? new NetResponse("", { status: 404 }) : site(path, init),
    });
    await expect(next.dispatch("install")).rejects.toThrow();
    expect(next.names()).toEqual(["moz-shell-v2"]);
    expect(next.paths("moz-shell-v2")).toEqual(before);
  });

  it("[P5-02] a first install finishes without a shell (push and sign-in never wait on it); a refresh brings it", async () => {
    const w = worker({ net: () => new NetResponse("", { status: 401 }) });
    await w.dispatch("install");
    await w.dispatch("activate");
    expect(w.names()).toEqual([]);
    w.net.current = site;
    w.clock.now += 11 * 60_000;
    await w.post({ type: "refresh-shell" });
    expect(w.paths("moz-shell-v2")).toContain("/offline");
  });

  it("[P5-02] a full phone is never an error, for an update either", async () => {
    const full = () => Promise.reject(new DOMException("full", "QuotaExceededError"));
    await expect(worker({ active: true, net: full }).dispatch("install")).resolves.toBeUndefined();
  });

  it("[P5-02] a refresh that fails half-way keeps the old page", async () => {
    const w = worker();
    await w.dispatch("install");
    await w.dispatch("activate");
    w.net.current = (path, init) =>
      path === "/offline"
        ? new NetResponse('<script src="/_next/static/b.js"></script>')
        : path === "/_next/static/b.js"
          ? new NetResponse("", { status: 500 })
          : site(path, init);
    w.clock.now += 11 * 60_000;
    await w.post({ type: "refresh-shell" });
    const page = await w.all.get("moz-shell-v2")?.match("/offline");
    expect(await page?.text()).toBe(PAGE);
    expect(w.paths("moz-shell-v2")).toContain("/_next/static/a.js");
  });

  it("[P5-02] taking over drops the P1-14 worker's shell and expired snapshots, keeps a fresh card", async () => {
    const w = worker();
    await w.get(CARD);
    w.all.set("moz-shell-v1", new FakeCache());
    w.net.current = (path, init) => (path === CARD ? snapshot("A", w.clock.now) : site(path, init));
    await w.get(CARD);
    await w.dispatch("install");
    await w.dispatch("activate");
    expect(w.names()).toEqual(["moz-card-token", "moz-shell-v2"]);
    w.clock.now += DAY;
    await w.dispatch("activate");
    expect(w.names()).toEqual(["moz-shell-v2"]);
  });
});

describe("[P5-02] the shell's files while offline", () => {
  const offline = async () => {
    const w = worker();
    await w.dispatch("install");
    await w.dispatch("activate");
    w.net.current = () => Promise.reject(new TypeError("offline"));
    expect(await (await w.get("/me", { mode: "navigate" }))?.text()).toBe(PAGE);
    w.fetched.length = 0;
    return w;
  };

  it("[P5-02] a built file is served from the shell without asking the network; its address never changes content", async () => {
    const w = await offline();
    expect(await (await w.get("/_next/static/a.js"))?.text()).toBe("js");
    expect(w.fetched).toEqual([]);
  });

  it("[P5-02] a built file the shell doesn't hold still goes to the network", async () => {
    const w = await offline();
    w.net.current = () => new NetResponse("other");
    expect(await (await w.get("/_next/static/z.js"))?.text()).toBe("other");
  });

  it("[P5-02] an icon or the manifest asks the network first: the same address may change", async () => {
    const w = await offline();
    w.net.current = () => new NetResponse("new icon");
    expect(await (await w.get("/icons/icon-192.png"))?.text()).toBe("new icon");
    w.net.current = () => Promise.reject(new TypeError("offline"));
    expect(await (await w.get("/icons/icon-192.png"))?.text()).toBe("file");
  });
});

describe("[P5-02] updates wait for the customer's tap", () => {
  it("[P5-02] only the exact message takes over", async () => {
    const w = worker({ active: true });
    await w.dispatch("install");
    for (const data of [null, "apply-update", { type: "APPLY-UPDATE" }, { type: "refresh-shell" }])
      await w.post(data);
    expect(w.skipWaiting).not.toHaveBeenCalled();
    await w.post({ type: "apply-update" });
    expect(w.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("[P5-14] a tab that missed the arrival asks the running version, and the new one introduces itself (KI-502)", async () => {
    const running = worker({ active: true });
    const next = worker({ active: true });
    const sent: Promise<unknown>[] = [];
    const handle = {
      postMessage: (data: unknown) => void sent.push(next.dispatch("message", { data, ports: [] })),
    };
    const ask = async () => {
      const source = { id: "tab" };
      await running.dispatch("message", { data: { type: "find-update" }, source, ports: [] });
      await Promise.all(sent);
      return next.told.splice(0).map((m) => ({ ...(m as object) }));
    };
    expect(await ask()).toEqual([]);
    running.registration.installing = handle;
    expect(await ask()).toEqual([{ type: "new-version", waiting: false }]);
    running.registration.installing = null;
    running.registration.waiting = handle;
    expect(await ask()).toEqual([{ type: "new-version", waiting: true }]);
    expect(next.skipWaiting).not.toHaveBeenCalled();
    // The tab was closed meanwhile.
    await next.post({ type: "introduce", to: "gone", waiting: true });
    expect(next.told).toEqual([]);
  });
});

describe("[P5-02] snapshots: the card and the Wallet only, one person's, a day at most", () => {
  const api =
    (w: { clock: { now: number } }, owner: string): Net =>
    (path, init) =>
      path.startsWith("/api/me/") ? snapshot(owner, w.clock.now) : site(path, init);
  const offline: Net = () => Promise.reject(new TypeError("offline"));

  it("[P5-02] both are kept and answer offline; other API responses never are", async () => {
    const w = worker();
    w.net.current = api(w, "A");
    await w.get(CARD);
    await w.get(WALLET);
    expect(await w.get("/api/me/receipts")).toBeUndefined();
    expect(await w.get("/api/sse/me")).toBeUndefined();
    expect(w.names()).toEqual(["moz-card-token", "moz-wallet-snapshot"]);
    w.net.current = offline;
    expect((await w.get(WALLET))?.status).toBe(200);
    w.clock.now += DAY;
    expect((await w.get(WALLET))?.status).toBe(503);
    expect(w.names()).toEqual(["moz-card-token"]);
  });

  it("[P5-02] a POST is never looked at", async () => {
    const w = worker();
    expect(await w.get(CARD, { method: "POST" })).toBeUndefined();
    expect(w.fetched).toEqual([]);
  });

  it("[P5-02] signed-out empties every personal cache and ends push", async () => {
    const w = worker();
    w.net.current = api(w, "A");
    await w.get(CARD);
    await w.get(WALLET);
    await w.post({ type: "signed-out" });
    expect(w.names()).toEqual([]);
    expect(w.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("[P5-02] a 401 on either clears both", async () => {
    const w = worker();
    w.net.current = api(w, "A");
    await w.get(CARD);
    await w.get(WALLET);
    w.net.current = () => new NetResponse("{}", { status: 401 });
    expect((await w.get(WALLET))?.status).toBe(401);
    expect(w.names()).toEqual([]);
  });

  it("[P5-02] the Wallet has no fallback for a server error; the card has while its QR is good", async () => {
    const w = worker();
    w.net.current = (path) =>
      snapshot("A", w.clock.now, path === CARD ? { expiresAt: w.clock.now + 5 * 60_000 } : {});
    await w.get(CARD);
    await w.get(WALLET);
    w.net.current = () => new NetResponse("{}", { status: 503 });
    expect((await w.get(CARD))?.status).toBe(200);
    expect((await w.get(WALLET))?.status).toBe(503);
    w.clock.now += 5 * 60_000;
    expect((await w.get(CARD))?.status).toBe(503);
  });

  /** A's response held back on its way; `meanwhile` happens; then it lands. */
  async function late(meanwhile: (w: ReturnType<typeof worker>) => Promise<unknown>) {
    const w = worker();
    let land: (res: Response) => void = () => undefined;
    w.net.current = () => new Promise<Response>((resolve) => (land = resolve));
    const asked = w.get(WALLET);
    await vi.waitFor(() => {
      expect(w.fetched).toHaveLength(1);
    });
    await meanwhile(w);
    land(snapshot("A", w.clock.now));
    expect((await asked)?.status).toBe(200);
    return w;
  }

  it("[P5-02] a response still on its way at sign-out is never stored", async () => {
    expect((await late((w) => w.post({ type: "signed-out" }))).names()).toEqual([]);
    expect((await late((w) => w.post({ type: "owner", owner: null }))).names()).toEqual([]);
  });

  it("[P5-02] nor once another account's page has loaded; push is left alone", async () => {
    const w = await late((w) => w.post({ type: "owner", owner: "B" }));
    expect(w.names()).toEqual([]);
    expect(w.unsubscribe).not.toHaveBeenCalled();
  });

  it("[P5-02] another account's page drops what is kept; the same account's keeps it", async () => {
    const w = worker();
    w.net.current = api(w, "A");
    await w.get(WALLET);
    await w.post({ type: "owner", owner: "A" });
    expect(w.names()).toEqual(["moz-wallet-snapshot"]);
    for (const owner of [undefined, 7, "", "x".repeat(23)]) await w.post({ type: "owner", owner });
    expect(w.names()).toEqual(["moz-wallet-snapshot"]);
    await w.post({ type: "owner", owner: "B" });
    expect(w.names()).toEqual([]);
    w.net.current = api(w, "B");
    await w.get(WALLET);
    expect(w.names()).toEqual(["moz-wallet-snapshot"]);
  });
});

describe("[P5-02] photos: our own public ones, 60 at most, gone at sign-out", () => {
  const image = () => new NetResponse("img", { headers: { "content-type": "image/webp" } });
  const optimised = (src: string) => `/_next/image?url=${encodeURIComponent(src)}&w=640&q=75`;

  it("[P5-02] shown from the cache at once, refreshed behind it", async () => {
    const w = worker({ net: image });
    const path = optimised("/demo/shops/brew.jpg");
    await w.get(path);
    expect(w.paths("moz-images-v1")).toEqual([path]);
    w.net.current = () => new NetResponse("new", { headers: { "content-type": "image/webp" } });
    expect(await (await w.get(path))?.text()).toBe("img");
    expect(await (await w.get(path))?.text()).toBe("new");
    w.net.current = () => Promise.reject(new TypeError("offline"));
    expect(await (await w.get(path))?.text()).toBe("new");
  });

  it.each([
    "/api/me/receipts/r1/photo",
    "/demo/shops/brew.jpg?x=1",
    "/demo/shops/../secret.jpg",
    optimised("/demo/shops/../x.jpg"),
    optimised("/demo/shops/%2e%2e/x.jpg"),
    optimised("https://evil.example/demo/shops/a.jpg"),
    `${optimised("/demo/shops/a.jpg")}&url=/api/me/x.jpg`,
    "/_next/image",
  ])("[P5-02] %s is left to the browser", async (path) => {
    const w = worker({ net: image });
    expect(await w.get(path)).toBeUndefined();
    expect(w.names()).toEqual([]);
  });

  it("[P5-02] errors, other types and other origins' answers are never kept", async () => {
    for (const res of [
      new NetResponse("", { status: 404, headers: { "content-type": "image/png" } }),
      new NetResponse("<html>", { headers: { "content-type": "text/html" } }),
      new NetResponse("img", { headers: { "content-type": "image/png" } }, "cors"),
    ]) {
      const w = worker({ net: () => res });
      await w.get("/demo/shops/a.jpg");
      expect(w.names()).toEqual([]);
    }
  });

  it("[P5-02] the 61st photo pushes out the one longest unseen", async () => {
    const w = worker({ net: image });
    for (let i = 0; i < 60; i++) await w.get(`/demo/shops/p${String(i)}.jpg`);
    await w.get("/demo/shops/p0.jpg");
    await w.get("/demo/shops/new.jpg");
    const kept = w.paths("moz-images-v1");
    expect(kept).toHaveLength(60);
    expect(kept).toContain("/demo/shops/p0.jpg");
    expect(kept).not.toContain("/demo/shops/p1.jpg");
  });

  it("[P5-02] a photo still refreshing at sign-out doesn't come back", async () => {
    const w = worker();
    let land: (res: Response) => void = () => undefined;
    w.net.current = () => new Promise<Response>((resolve) => (land = resolve));
    const asked = w.get("/demo/shops/a.jpg");
    await vi.waitFor(() => {
      expect(w.fetched).toHaveLength(1);
    });
    await w.post({ type: "signed-out" });
    land(image());
    await asked;
    expect(w.names()).toEqual([]);
  });

  /** A's visit: a photo and a card kept, then the worker stopped and started again `later` ms on. */
  async function restarted(later: number) {
    const before = worker();
    before.net.current = (path) => (path === CARD ? snapshot("A", before.clock.now) : image());
    await before.post({ type: "owner", owner: "A" });
    await before.get("/demo/shops/a.jpg");
    await before.get(CARD);
    const after = worker({ from: before.all, net: image });
    after.clock.now += later;
    return after;
  }

  it("[P5-13] after a lapsed session, expired snapshots and a worker restart, another account's page drops them", async () => {
    const w = await restarted(DAY);
    await w.post({ type: "owner", owner: "B" });
    expect(w.names()).toEqual([]);
    expect(w.unsubscribe).not.toHaveBeenCalled();
    await w.get("/demo/shops/b.jpg");
    await w.post({ type: "owner", owner: "B" });
    expect(w.paths("moz-images-v1")).toEqual(["/demo/shops/b.jpg"]);
  });

  it("[P5-13] also when the other account's card lands before its page says whose it is", async () => {
    const w = await restarted(DAY);
    w.net.current = () => snapshot("B", w.clock.now);
    await w.get(CARD);
    expect(w.names()).toEqual(["moz-card-token"]);
    await w.post({ type: "owner", owner: "B" });
    expect(w.names()).toEqual(["moz-card-token"]);
  });

  it("[P5-13] or at the same moment", async () => {
    const w = await restarted(DAY);
    w.net.current = () => snapshot("B", w.clock.now);
    await Promise.all([w.post({ type: "owner", owner: "B" }), w.get(CARD)]);
    expect(w.names()).toEqual(["moz-card-token"]);
  });

  it("[P5-13] the same person's fresh card after a restart keeps them", async () => {
    const w = await restarted(DAY - 1);
    w.net.current = () => snapshot("A", w.clock.now);
    await w.get(CARD);
    expect(w.names()).toEqual(["moz-card-token", "moz-images-v1"]);
  });

  it("[P5-13] a restart keeps them while a snapshot says it is the same person", async () => {
    const w = await restarted(DAY - 1);
    await w.post({ type: "owner", owner: "A" });
    expect(w.names()).toEqual(["moz-card-token", "moz-images-v1"]);
  });

  it("[P5-13] a first page's card, still on its way when the page says whose it is, is kept", async () => {
    const w = worker();
    let land: (res: Response) => void = () => undefined;
    w.net.current = () => new Promise<Response>((resolve) => (land = resolve));
    const asked = w.get(CARD);
    await vi.waitFor(() => {
      expect(w.fetched).toHaveLength(1);
    });
    await w.post({ type: "owner", owner: "A" });
    land(snapshot("A", w.clock.now));
    await asked;
    expect(w.names()).toEqual(["moz-card-token"]);
  });
});

describe("[P5-14] a phone that refuses to delete: nobody else's copy is served, and the page hears it", () => {
  const offline: Net = () => Promise.reject(new TypeError("offline"));
  const as =
    (w: { clock: { now: number } }, owner: string): Net =>
    () =>
      snapshot(owner, w.clock.now, { expiresAt: w.clock.now + 5 * 60_000 });

  /** What the phone refuses, whole caches and single entries alike, from now on or no more. */
  const refuse = (w: ReturnType<typeof worker>, names: string[]): void => {
    w.stuck.clear();
    for (const name of names) w.stuck.add(name);
    for (const [name, cache] of w.all) cache.frozen = w.stuck.has(name);
  };

  /** A's card and Wallet kept, in a phone that won't let them go. */
  async function stuckWithA() {
    const w = worker();
    w.net.current = as(w, "A");
    await w.post({ type: "owner", owner: "A" });
    await w.get(CARD);
    await w.get(WALLET);
    refuse(w, ["moz-card-token", "moz-wallet-snapshot"]);
    return w;
  }
  const ownerOf = async (res: Response | undefined) =>
    ((await res?.json()) as { owner: string }).owner;

  it("[P5-14] every message is answered: ok when it is done, not ok when a delete failed", async () => {
    const w = await stuckWithA();
    expect(await w.post({ type: "owner", owner: "A" })).toEqual([{ ok: true }]);
    expect(await w.post({ type: "owner", owner: "B" })).toEqual([{ ok: false }]);
    expect(await w.post({ type: "owner", owner: null })).toEqual([{ ok: false }]);
    expect(await w.post({ type: "signed-out" })).toEqual([{ ok: false }]);
    refuse(w, []);
    expect(await w.post({ type: "signed-out" })).toEqual([{ ok: true }]);
    expect(w.names()).toEqual([]);
  });

  it("[P5-14] one refused delete doesn't stop the others, nor the end of push", async () => {
    const w = await stuckWithA();
    refuse(w, ["moz-card-token"]);
    await w.post({ type: "signed-out" });
    expect(w.names()).toEqual(["moz-card-token"]);
    expect(w.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a sign-out", { type: "signed-out" }],
    ["a signed-out page", { type: "owner", owner: null }],
    ["another account's page", { type: "owner", owner: "B" }],
  ])("[P5-14] after %s the copy left behind is never served", async (_what, message) => {
    const w = await stuckWithA();
    await w.post(message);
    w.net.current = offline;
    expect((await w.get(CARD))?.status).toBe(503);
    expect((await w.get(WALLET))?.status).toBe(503);
    // Nor for a server error, where the card has its own fallback.
    w.net.current = () => new NetResponse("{}", { status: 500 });
    expect((await w.get(CARD))?.status).toBe(500);
  });

  it("[P5-14] a 401 still reaches the page, and the copy left behind is not served after it", async () => {
    const w = await stuckWithA();
    w.net.current = () => new NetResponse("{}", { status: 401 });
    expect((await w.get(CARD))?.status).toBe(401);
    w.net.current = offline;
    expect((await w.get(WALLET))?.status).toBe(503);
  });

  it("[P5-14] the next person's own card is kept and served, also when it lands before their page says who they are", async () => {
    for (const told of [true, false]) {
      const w = await stuckWithA();
      await w.post({ type: "signed-out" });
      if (told) await w.post({ type: "owner", owner: "B" });
      w.net.current = as(w, "B");
      await w.get(CARD);
      w.net.current = offline;
      expect(await ownerOf(await w.get(CARD))).toBe("B");
      expect((await w.get(WALLET))?.status).toBe(503); // still A's
    }
  });

  it("[P5-14] the next page load tries the delete again", async () => {
    const w = await stuckWithA();
    await w.post({ type: "owner", owner: "B" });
    refuse(w, []);
    expect(await w.post({ type: "owner", owner: "B" })).toEqual([{ ok: true }]);
    expect(w.names()).toEqual([]);
  });

  it("[P5-14] a worker that has just started and heard of nobody serves the signed-in person offline", async () => {
    const before = await stuckWithA();
    const w = worker({ from: before.all, net: offline });
    expect(await ownerOf(await w.get(CARD))).toBe("A");
    expect(await ownerOf(await w.get(WALLET))).toBe("A");
    // Their own page keeps it so.
    await w.post({ type: "owner", owner: "A" });
    expect(await ownerOf(await w.get(CARD))).toBe("A");
  });

  it.each([
    ["a sign-out", { type: "signed-out" }],
    ["a signed-out page", { type: "owner", owner: null }],
    ["another account's page", { type: "owner", owner: "B" }],
  ])(
    "[P5-14] after %s a cache that can't be deleted is emptied, so a worker that starts later has nothing to serve",
    async (_what, message) => {
      const before = await stuckWithA();
      // Only the whole cache is refused; its entries can go.
      for (const cache of before.all.values()) cache.frozen = false;
      expect(await before.post(message)).toEqual([{ ok: true }]);
      const w = worker({ from: before.all, net: offline });
      expect((await w.get(CARD))?.status).toBe(503);
      expect((await w.get(WALLET))?.status).toBe(503);
      // Nor does the next page load count as another change of hands.
      w.showing.push("n1");
      expect(await w.post({ type: "owner", owner: "B" })).toEqual([{ ok: true }]);
      expect(w.showing).toEqual(["n1"]);
    },
  );

  it("[P5-14] a card the server no longer gives is emptied out too", async () => {
    const w = await stuckWithA();
    for (const cache of w.all.values()) cache.frozen = false;
    w.net.current = () => new NetResponse("{}", { status: 404 });
    expect((await w.get(CARD))?.status).toBe(404);
    w.net.current = offline;
    expect((await w.get(CARD))?.status).toBe(503);
  });

  it("[P5-14] an expired copy that can't be deleted is an offline answer, not a broken one", async () => {
    const w = await stuckWithA();
    w.clock.now += DAY;
    w.net.current = offline;
    expect((await w.get(CARD))?.status).toBe(503);
  });
});

describe("[P5-14] notifications already showing go with the person they were for", () => {
  it.each([
    ["a sign-out", { type: "signed-out" }],
    ["a page loaded signed out", { type: "owner", owner: null }],
    ["another account's page", { type: "owner", owner: "B" }],
  ])("[P5-14] %s closes them", async (_what, message) => {
    const w = worker();
    await w.post({ type: "owner", owner: "A" });
    w.showing.push("n1", "n2");
    expect(await w.post(message)).toEqual([{ ok: true }]);
    expect(w.showing).toEqual([]);
  });

  it("[P5-14] the same person's page leaves them, also in a worker that has just started", async () => {
    const w = worker();
    w.showing.push("n1");
    await w.post({ type: "owner", owner: "A" });
    await w.post({ type: "owner", owner: "A" });
    expect(w.showing).toEqual(["n1"]);
  });

  it("[P5-14] a new sign-in after a sign-out leaves what came since", async () => {
    const w = worker();
    await w.post({ type: "signed-out" });
    w.showing.push("n1");
    await w.post({ type: "owner", owner: "A" });
    expect(w.showing).toEqual(["n1"]);
  });

  it("[P5-14] a browser without the call, or one that fails: the rest is as before", async () => {
    const old = worker({ oldBrowser: true });
    expect(await old.post({ type: "signed-out" })).toEqual([{ ok: true }]);
    const w = worker();
    w.shown.read = () => Promise.reject(new TypeError("no"));
    expect(await w.post({ type: "signed-out" })).toEqual([{ ok: true }]);
    expect(w.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("[P5-14] the page's answer doesn't wait for them", async () => {
    const w = worker();
    w.shown.read = () => new Promise(() => undefined);
    const answers: unknown[] = [];
    void w.dispatch("message", {
      data: { type: "signed-out" },
      ports: [{ postMessage: (a: unknown) => void answers.push(a) }],
    });
    await vi.waitFor(() => {
      expect(answers).toHaveLength(1);
    });
  });
});
