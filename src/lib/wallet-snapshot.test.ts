import { describe, expect, it } from "vitest";
import { walletSnapshot, WALLET_SNAPSHOT_MS, WALLET_SNAPSHOT_SHOPS } from "./wallet-snapshot";

const card = (n: number) => ({
  name: `Shop ${String(n)}`,
  progress: 0.72,
  meta: "720 / 1,000 · Free coffee",
  availability: "live" as const,
  // What the Wallet's own card also holds, and the phone must not keep.
  membershipId: "m-secret",
  shopId: "s-secret",
  address: "1 High Street",
  logoUrl: "https://cdn/x.webp",
  lastVisitAt: new Date(),
});

describe("[P5-02] the Wallet snapshot kept on the phone", () => {
  it("[P5-02] holds exactly the fields the offline screen shows", () => {
    const now = Date.UTC(2026, 11, 15);
    const view = {
      cards: [card(1)],
      summary: { gold: 720, shops: 1, rewardsReady: 2 },
      activity: [{ shopName: "Shop 1", gold: "+120 gold" }],
    };
    expect(walletSnapshot(view, "tag", now)).toStrictEqual({
      shops: [
        { name: "Shop 1", progress: 0.72, line: "720 / 1,000 · Free coffee", availability: "live" },
      ],
      totals: { gold: 720, shops: 1 },
      serverNow: now,
      cacheUntil: now + WALLET_SNAPSHOT_MS,
      owner: "tag",
    });
  });

  it("[P5-02] caps the shops and still counts them all", () => {
    const n = WALLET_SNAPSHOT_SHOPS + 5;
    const cards = Array.from({ length: n }, (_, i) => card(i));
    const s = walletSnapshot({ cards, summary: { gold: 1, shops: n } }, "t", 0);
    expect(s.shops).toHaveLength(WALLET_SNAPSHOT_SHOPS);
    expect(s.shops[0]?.name).toBe("Shop 0");
    expect(s.totals.shops).toBe(n);
  });
});
