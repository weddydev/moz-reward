/**
 * The Wallet as the phone keeps it for when there is no network (P5-02; PRODUCT §18 "wallet snapshot"; plan
 * docs/plans/p5-02.md §2.B). The least the offline screen shows, because it stays on the phone: no customer name,
 * ids, addresses, visits, earned rewards or codes (the progress line does name the shop's next reward). Pure, shared by the route and the offline page.
 */
export const WALLET_SNAPSHOT_MS = 24 * 60 * 60_000;
/** The Wallet's first shops, in its own order; `shops` in the totals still counts them all. */
export const WALLET_SNAPSHOT_SHOPS = 30;

export type WalletSnapshotShop = {
  name: string;
  /** 0-1 of the current ingot. */
  progress: number;
  /** The Wallet card's own line: "720 / 1,000 · Free coffee & cake". */
  line: string;
  availability: "live" | "suspended" | "closed";
};

export type WalletSnapshot = {
  shops: WalletSnapshotShop[];
  totals: { gold: number; shops: number };
  /** Server clock (ms): the length of its life; the phone counts it from when it arrived. */
  serverNow: number;
  cacheUntil: number;
  /** The member card's own tag (`cardOwnerTag`): whose it is, one-way. */
  owner: string;
};

type View = {
  cards: ReadonlyArray<{
    name: string;
    progress: number;
    meta: string;
    availability: WalletSnapshotShop["availability"];
  }>;
  summary: { gold: number; shops: number };
};

export function walletSnapshot(view: View, owner: string, now: number): WalletSnapshot {
  return {
    shops: view.cards.slice(0, WALLET_SNAPSHOT_SHOPS).map((c) => ({
      name: c.name,
      progress: c.progress,
      line: c.meta,
      availability: c.availability,
    })),
    totals: { gold: view.summary.gold, shops: view.summary.shops },
    serverNow: now,
    cacheUntil: now + WALLET_SNAPSHOT_MS,
    owner,
  };
}
