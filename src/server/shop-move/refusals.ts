import "server-only";

/**
 * TEMPORARY (T-34, removed after P6-01). Why the exporter or the importer stops (fu-B-p601tool; plan §6). A refusal names a shop code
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
  "shop-picture-missing":
    "a picture in use isn't in storage: the owner uploads it again, or removes it",
  "shop-picture-file":
    "a picture in use isn't the plain picture its row names: the owner uploads it again, or removes it",
  "user-unknown": "--exclude-user: not a member or team member of these shops",
  "user-blocked": "blocked: unblock or exclude them",
  "user-market-suspended": "suspended from the marketplace: finish it or exclude them",
  "user-data-request": "an open data request: finish it first",
  "user-complaint": "an open complaint: finish it first",
  "user-recovery": "an open account recovery: finish it first",
  "user-fraud-flag": "an open fraud flag: close it or exclude them",
  "user-other-country": "also belongs to a shop outside the UK: exclude them or decide by hand",
  // The importer's own: what production already has, and what a sound archive never holds.
  "shop-imported":
    "already imported, while other shops of this archive aren't: export only the new ones",
  "shop-here": "already here without an import of its own",
  "shop-slug-taken": "another shop here has its web address",
  "shop-code-taken": "another shop here has its shop code",
  "user-email-taken": "another account here has their email",
  "user-email-differs": "already here with a different email",
  "user-left-out-here": "left out of this archive, but already here by name: decide by hand",
  "user-member-id-taken": "another customer here has their member ID",
  "user-referral-code-taken": "another member here has their referral code",
  "user-seeded": "a seeded or load-test person who isn't left out",
  "shop-in-use": "is on production, so its files are in use",
  "user-no-shop": "belongs to none of the shops in the archive",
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

/** A fault in the archive or the run, in words that hold no value from it: safe to print. */
export class ImportRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportRefused";
  }
}

/** Stops when there is at least one reason, with all of them. */
export function refuseOn(refusals: readonly Refusal[]): void {
  if (refusals.length > 0) throw new MoveRefused(refusals);
}
