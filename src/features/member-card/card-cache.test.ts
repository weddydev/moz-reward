import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CARD_CACHE,
  CARD_URL,
  clearCardCache,
  fetchCard,
  offlineWallet,
  PERSONAL_CACHES,
  PUSH_ANSWER_MS,
  RECEIVED_HEADER,
  syncOwner,
  WALLET_CACHE,
  WALLET_URL,
} from "./card-cache";

/**
 * P5-13 (P5-02 security review, LOW): what the page deletes and tells the worker when the phone changes hands. Another
 * account's push is re-bound or dropped by `rebindPush` (push-client.test.ts); "signed-out", the message that ends this
 * browser's push subscription, is for a signed-out page and for when nobody could say whose the subscription is. The
 * worker's half is src/lib/sw-cache.test.ts.
 */
const rebindPush = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock("@/features/notifications/push-client", () => ({ rebindPush }));

type Message = { type: string; owner?: string | null };

const kept = (owner: string): Response =>
  new Response(JSON.stringify({ owner }), { headers: { [RECEIVED_HEADER]: "1" } });

let stored: Map<string, Map<string, Response>>;
let told: Message[];
/** The message types the worker in charge knows (an older version ignores the others and never answers). */
let knows: string[];
let online: boolean;
/** What the worker answers a message it knows (P5-14: `ok: false` when a delete failed). */
let answers: (type: string) => { ok: boolean };
/** How many times the page asked the phone to delete each cache. */
let deletes: string[];
let showing: number;

const keep = (cache: string, url: string, owner: string): void => {
  stored.set(cache, new Map([[url, kept(owner)]]));
};

beforeEach(() => {
  stored = new Map();
  told = [];
  online = true;
  answers = () => ({ ok: true });
  deletes = [];
  showing = 0;
  knows = ["owner", "signed-out"];
  rebindPush.mockReset().mockResolvedValue(true);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("caches", {
    has: (name: string) => Promise.resolve(stored.has(name)),
    open: (name: string) =>
      Promise.resolve({
        match: (url: string) => Promise.resolve(stored.get(name)?.get(url)?.clone()),
      }),
    delete: (name: string) => {
      deletes.push(name);
      return Promise.resolve(stored.delete(name));
    },
  });
  vi.stubGlobal("navigator", {
    get onLine() {
      return online;
    },
    serviceWorker: {
      controller: {
        postMessage: (message: Message, [port]: [MessagePort]) => {
          told.push(message);
          if (knows.includes(message.type)) port.postMessage(answers(message.type));
        },
      },
      getRegistration: () =>
        Promise.resolve({
          getNotifications: () =>
            Promise.resolve(
              Array.from({ length: showing }, () => ({ close: () => (showing -= 1) })),
            ),
        }),
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A's card, Wallet and photos on the phone. */
const phoneOfA = (): void => {
  keep(CARD_CACHE, CARD_URL, "A");
  keep(WALLET_CACHE, WALLET_URL, "A");
  keep("moz-images-v1", "/demo/shops/a.jpg", "A");
};

describe("[P5-13] a page says whose phone it is", () => {
  it("[P5-13] another account: everything kept goes, the worker drops what is on its way, push is asked about", async () => {
    phoneOfA();
    await syncOwner("B");
    expect([...stored.keys()]).toEqual([]);
    // `null` voids every fetch still on its way for A, in versions already on phones too; then B's page is announced.
    expect(told).toEqual([
      { type: "owner", owner: null },
      { type: "owner", owner: "B" },
    ]);
    // The server said whose the subscription is: B keeps their own, someone else's is already dropped.
    expect(rebindPush).toHaveBeenCalledTimes(1);
  });

  const ended = [
    { type: "owner", owner: null },
    { type: "owner", owner: "B" },
    { type: "signed-out" },
    { type: "owner", owner: "B" },
  ];

  it.each([
    ["the server refused", () => rebindPush.mockResolvedValue(false)],
    ["the code didn't load", () => rebindPush.mockRejectedValue(new TypeError("Load failed"))],
    ["offline", () => (online = false)],
  ])("[P5-13] another account, no answer about push (%s): push ends here", async (_why, given) => {
    given();
    phoneOfA();
    await syncOwner("B");
    expect(told).toEqual(ended);
  });

  it("[P5-13] another account, an answer that never comes: push ends here", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    rebindPush.mockReturnValue(new Promise(() => undefined));
    phoneOfA();
    const synced = syncOwner("B");
    await vi.waitFor(() => {
      expect(rebindPush).toHaveBeenCalledTimes(1);
    });
    await vi.advanceTimersByTimeAsync(PUSH_ANSWER_MS);
    await synced;
    expect(told).toEqual(ended);
  });

  it("[P5-13] another account, the page is left before the answer: push ends here; not after one", async () => {
    let answer: (settled: boolean) => void = () => undefined;
    rebindPush.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    phoneOfA();
    const synced = syncOwner("B");
    await vi.waitFor(() => {
      expect(rebindPush).toHaveBeenCalledTimes(1);
    });
    window.dispatchEvent(new Event("pagehide"));
    await vi.waitFor(() => {
      expect(told.at(-1)).toEqual({ type: "signed-out" });
    });
    answer(true);
    await synced;
    told.length = 0;
    window.dispatchEvent(new Event("pagehide"));
    await Promise.resolve();
    expect(told).toEqual([]);
  });

  it.each([
    ["only the card", CARD_CACHE, CARD_URL],
    ["only the Wallet", WALLET_CACHE, WALLET_URL],
  ])("[P5-13] another account's page finds %s of the first person", async (_what, cache, url) => {
    keep(cache, url, "A");
    keep("moz-images-v1", "/demo/shops/a.jpg", "A");
    await syncOwner("B");
    expect([...stored.keys()]).toEqual([]);
  });

  it("[P5-13] a page loaded signed out with someone's data kept: it all goes and push ends", async () => {
    // A team session's own limit (12 h, 2 h for an admin) isn't in the server's "live": the phone would go on ringing.
    phoneOfA();
    await syncOwner(null);
    expect([...stored.keys()]).toEqual([]);
    expect(told).toEqual([{ type: "signed-out" }]);
    expect(rebindPush).not.toHaveBeenCalled();
  });

  it("[P5-13] a page loaded signed out with nothing kept only says so", async () => {
    await syncOwner(null);
    expect(told).toEqual([{ type: "owner", owner: null }]);
  });

  it("[P5-13] the same account keeps it all; the worker is told all the same", async () => {
    phoneOfA();
    await syncOwner("A");
    expect([...stored.keys()].sort()).toEqual([...PERSONAL_CACHES].sort());
    expect(told).toEqual([{ type: "owner", owner: "A" }]);
    expect(rebindPush).not.toHaveBeenCalled();
  });

  it("[P5-13] a card still on its way for the first person is given up", async () => {
    phoneOfA();
    let aborted = false;
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) => {
          init.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    );
    const card = fetchCard();
    await syncOwner("B");
    expect(aborted).toBe(true);
    expect(await card).toEqual({ kind: "unavailable" });
  });

  it('[P5-13] a worker from before P5-02 doesn\'t know "owner": it gets the one message that makes it forget', async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    knows = ["signed-out"];
    phoneOfA();
    const synced = syncOwner("B");
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => {
      expect(told).toHaveLength(3);
    });
    await vi.advanceTimersByTimeAsync(5000);
    await synced;
    expect(told.map((m) => m.type)).toEqual(["owner", "signed-out", "owner"]);
    expect([...stored.keys()]).toEqual([]);
  });

  it("[P5-13] no worker, or no Cache API: nothing to do, never an error", async () => {
    vi.stubGlobal("navigator", {});
    phoneOfA();
    await syncOwner("B");
    expect([...stored.keys()]).toEqual([]);
    vi.stubGlobal("caches", undefined);
    await expect(syncOwner("B")).resolves.toBeUndefined();
  });
});

describe("[P5-14] a worker that couldn't delete says so", () => {
  it("[P5-14] another account: the page tries once more itself; their own push is not ended for it", async () => {
    answers = () => ({ ok: false });
    phoneOfA();
    await syncOwner("B");
    expect(told).toEqual([
      { type: "owner", owner: null },
      { type: "owner", owner: "B" },
    ]);
    expect(deletes).toEqual([...PERSONAL_CACHES, ...PERSONAL_CACHES]);
  });

  it("[P5-14] a sign-out: the page tries once more itself, then goes on", async () => {
    answers = () => ({ ok: false });
    phoneOfA();
    await clearCardCache();
    expect(told).toEqual([{ type: "signed-out" }]);
    expect(deletes).toEqual([...PERSONAL_CACHES, ...PERSONAL_CACHES]);
  });

  it("[P5-14] the phone refusing the page's deletes too is never an error, nor asked for ever", async () => {
    answers = () => ({ ok: false });
    phoneOfA();
    vi.stubGlobal("caches", {
      has: (name: string) => Promise.resolve(stored.has(name)),
      open: (name: string) =>
        Promise.resolve({ match: (url: string) => Promise.resolve(stored.get(name)?.get(url)) }),
      delete: (name: string) => {
        deletes.push(name);
        return Promise.reject(new DOMException("storage", "UnknownError"));
      },
    });
    await expect(syncOwner("B")).resolves.toBeUndefined();
    await expect(clearCardCache()).resolves.toBeUndefined();
    expect(deletes).toHaveLength(4 * PERSONAL_CACHES.length);
  });
});

describe("[P5-14] notifications already showing (the worker in charge may be an older version)", () => {
  it("[P5-14] a sign-out and another account's page close them; the same account's doesn't", async () => {
    showing = 2;
    phoneOfA();
    await syncOwner("A");
    expect(showing).toBe(2);
    await syncOwner("B");
    await vi.waitFor(() => {
      expect(showing).toBe(0);
    });
    showing = 1;
    await clearCardCache();
    await vi.waitFor(() => {
      expect(showing).toBe(0);
    });
  });
});

describe("[P5-13] the offline page's Wallet", () => {
  const answer = (owner: string): void => {
    vi.stubGlobal("fetch", () => Promise.resolve(kept(owner)));
  };

  it("[P5-13] two people's leftovers: neither is shown, both go, push ends (nobody to ask offline)", async () => {
    keep(CARD_CACHE, CARD_URL, "B");
    keep(WALLET_CACHE, WALLET_URL, "A");
    answer("A");
    expect(await offlineWallet()).toBeNull();
    expect([...stored.keys()]).toEqual([]);
    expect(told).toEqual([{ type: "signed-out" }]);
  });

  it("[P5-13] the card's own Wallet is shown", async () => {
    phoneOfA();
    answer("A");
    expect(await offlineWallet()).toMatchObject({ wallet: { owner: "A" }, receivedAt: 1 });
    expect(told).toEqual([]);
  });
});

it('[P5-13] a real sign-out still says "signed-out", which ends the push subscription', async () => {
  phoneOfA();
  await clearCardCache();
  expect([...stored.keys()]).toEqual([]);
  expect(told).toEqual([{ type: "signed-out" }]);
});
