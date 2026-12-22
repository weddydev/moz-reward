import "server-only";

/**
 * TEMPORARY (T-34, removed after P6-01). Why the exporter stops (fu-B-p601tool; plan §6). A refusal names a shop code
 * or a user id, never anything else about them.
 */
export const REFUSALS = {
  "shop-unknown": "there is no shop with this code",
  "shop-not-uk": "the shop or its application isn't in the UK",
  "shop-seeded": "a seeded demo shop",
  "shop-load-test": "a load-test shop",
  "shop-pending": "the shop isn't activated yet",
  "shop-closed": "the shop is closed",
  "shop-not-suspended":
    "the shop isn't suspended: suspend it first, so nothing changes during the move",
  "shop-no-application": "the shop has no approved application",
  "shop-application-address":
    "the application's address isn't that of someone who moves with the shop: decide this case by hand",
  "shop-no-owner": "no active owner moves with the shop, so nobody could be invited",
  "shop-fraud-flag": "an open fraud flag on the shop or its team: close it first",
  "shop-picture": "a picture in use isn't ready",
  "shop-photos": "the shop has photos, and this release can't carry them yet (step E)",
  "user-unknown": "--exclude-user: not a member or team member of these shops",
  "user-blocked": "blocked: unblock or exclude them",
  "user-market-suspended": "suspended from the marketplace: finish it or exclude them",
  "user-data-request": "an open data request: finish it first",
  "user-complaint": "an open complaint: finish it first",
  "user-recovery": "an open account recovery: finish it first",
  "user-fraud-flag": "an open fraud flag: close it or exclude them",
  "user-other-country": "also belongs to a shop outside the UK: exclude them or decide by hand",
} as const;
export type RefusalKind = keyof typeof REFUSALS;

/** `id` is a shop code for `shop-…`, a user id for `user-…`. */
export type Refusal = { readonly kind: RefusalKind; readonly id: string };

export class MoveRefused extends Error {
  constructor(readonly refusals: readonly Refusal[]) {
    super(`the move is refused for ${String(refusals.length)} reason(s)`);
    this.name = "MoveRefused";
  }
}

/** Stops when there is at least one reason, with all of them. */
export function refuseOn(refusals: readonly Refusal[]): void {
  if (refusals.length > 0) throw new MoveRefused(refusals);
}
