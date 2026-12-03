import type { ShopStatus } from "@/lib/loyalty/redeem";

/**
 * Pure rules for the admin's shop actions (P2-12, PRODUCT §15–16; plan `docs/phases/P2-12-plan.md` §2). The
 * services apply them inside one transaction with a compare-and-set on the status, so these say what is allowed
 * and the database makes sure it happens once.
 */
export type AdminShopAction = "suspend" | "restore" | "close";

/** Rewards at a closed shop still redeem for this many days (PRODUCT §15; the DB's `shop_redeemable`, 0034). */
export const CLOSURE_REDEEM_DAYS = 30;
const DAY_MS = 86_400_000;

/** Every admin shop action needs a reason (audited, quoted in the owner's email where relevant). */
export const ADMIN_REASON = { min: 10, max: 500 } as const;

const DATED: ReadonlySet<ShopStatus> = new Set(["active", "expiring", "grace", "restricted"]);

/** Why `action` can't be applied to a shop in `status`, or null when it can. */
export function adminShopActionProblem(action: AdminShopAction, status: ShopStatus): string | null {
  if (status === "pending") return "This shop is not active yet. Review its application instead.";
  switch (action) {
    case "suspend":
      if (DATED.has(status)) return null;
      return status === "suspended"
        ? "This shop is already suspended."
        : "This shop is closed and can't be suspended.";
    case "restore":
      if (status === "suspended") return null;
      return status === "closed"
        ? "This shop is closed. A closed shop can't be restored."
        : "This shop isn't suspended.";
    case "close":
      return status === "closed" ? "This shop is already closed." : null;
  }
}

/** Why a reason isn't acceptable, or null. Length counts the trimmed text. */
export function reasonProblem(reason: string): string | null {
  const n = reason.trim().length;
  if (n < ADMIN_REASON.min) return `Give a reason of at least ${ADMIN_REASON.min} characters.`;
  if (n > ADMIN_REASON.max) return `Keep the reason under ${ADMIN_REASON.max} characters.`;
  return null;
}

/** How long a suspension lasted (C-109): what every still-valid reward's expiry moves on by on restore. */
export function pausedMs(suspendedAt: Date, restoredAt: Date): number {
  return Math.max(0, restoredAt.getTime() - suspendedAt.getTime());
}

/**
 * A reward's expiry after a restore (C-109), or null when it doesn't move: only rewards still valid at the moment
 * the shop was suspended (`expiresAt > suspendedAt`) get the pause back. The DB function `restore_shop_rewards`
 * applies the same rule in SQL; the integration test checks the two agree.
 */
export function shiftedExpiry(expiresAt: Date, suspendedAt: Date, restoredAt: Date): Date | null {
  if (expiresAt.getTime() <= suspendedAt.getTime()) return null;
  return new Date(expiresAt.getTime() + pausedMs(suspendedAt, restoredAt));
}

/** The last instant a closed shop's rewards redeem (exclusive), as `shop_redeemable` counts it. */
export function closureRedeemUntil(closedAt: Date): Date {
  return new Date(closedAt.getTime() + CLOSURE_REDEEM_DAYS * DAY_MS);
}

/** Whether the archive job should archive a closed shop now (its 30 redeem days are over). */
export function isArchiveDue(closedAt: Date | null, now: Date): boolean {
  return closedAt !== null && now.getTime() >= closureRedeemUntil(closedAt).getTime();
}
