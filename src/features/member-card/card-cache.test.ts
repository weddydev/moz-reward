import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CARD_CACHE,
  CARD_URL,
  clearCardCache,
  fetchCard,
  offlineWallet,
  PERSONAL_CACHES,
  RECEIVED_HEADER,
  syncOwner,
  WALLET_CACHE,
  WALLET_URL,
} from "./card-cache";

/**
 * P5-13 (P5-02 security review, LOW): what the page deletes and tells the worker when the phone changes hands. Only a
 * real sign-out says "signed-out", the message that also ends this browser's push subscription. The worker's half is
 * src/lib/sw-cache.test.ts.
 */
type Message = { type: string; owner?: string | null };

const kept = (owner: string): Response =>
  new Response(JSON.stringify({ owner }), { headers: { [RECEIVED_HEADER]: "1" } });

let stored: Map<string, Map<string, Response>>;
let told: Message[];
/** The message types the worker in charge knows (an older version ignores the others and never answers). */
let knows: string[];

const keep = (cache: string, url: string, owner: string): void => {
  stored.set(cache, new Map([[url, kept(owner)]]));
};

beforeEach(() => {
  stored = new Map();
  told = [];
  knows = ["owner", "signed-out"];
  vi.stubGlobal("caches", {
    has: (name: string) => Promise.resolve(stored.has(name)),
    open: (name: string) =>
      Promise.resolve({
        match: (url: string) => Promise.resolve(stored.get(name)?.get(url)?.clone()),
      }),
    delete: (name: string) => Promise.resolve(stored.delete(name)),
  });
  vi.stubGlobal("navigator", {
    serviceWorker: {
      controller: {
        postMessage: (message: Message, [port]: [MessagePort]) => {
          told.push(message);
          if (knows.includes(message.type)) port.postMessage({ ok: true });
        },
      },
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
  it("[P5-13] another account: everything kept goes, the worker drops what is on its way, push is left alone", async () => {
    phoneOfA();
    await syncOwner("B");
    expect([...stored.keys()]).toEqual([]);
    // `null` voids every fetch still on its way for A, in versions already on phones too; then B's page is announced.
    expect(told).toEqual([
      { type: "owner", owner: null },
      { type: "owner", owner: "B" },
    ]);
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

  it("[P5-13] signed out by a lapsed session: everything kept goes, push is left alone", async () => {
    phoneOfA();
    await syncOwner(null);
    expect([...stored.keys()]).toEqual([]);
    expect(told).toEqual([{ type: "owner", owner: null }]);
  });

  it("[P5-13] the same account keeps it all; the worker is told all the same", async () => {
    phoneOfA();
    await syncOwner("A");
    expect([...stored.keys()].sort()).toEqual([...PERSONAL_CACHES].sort());
    expect(told).toEqual([{ type: "owner", owner: "A" }]);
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

describe("[P5-13] the offline page's Wallet", () => {
  const answer = (owner: string): void => {
    vi.stubGlobal("fetch", () => Promise.resolve(kept(owner)));
  };

  it("[P5-13] two people's leftovers: neither is shown, both go, push is left alone", async () => {
    keep(CARD_CACHE, CARD_URL, "B");
    keep(WALLET_CACHE, WALLET_URL, "A");
    answer("A");
    expect(await offlineWallet()).toBeNull();
    expect([...stored.keys()]).toEqual([]);
    expect(told).toEqual([{ type: "owner", owner: null }]);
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
