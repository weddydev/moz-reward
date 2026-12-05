/**
 * What a customer can do with an offer, and where their claim stands (P3-06, PRODUCT §8). Pure and client-safe; the
 * claim guard (0068) decides, these only pick what the screen offers.
 */
import type { OfferStatus } from "./rules";

/** An admin's reason for removing an offer (P3-06): shown to the shop, kept in the audit log. */
export const REMOVE_REASON = { min: 10, max: 300 } as const;

export type ClaimFacts = {
  /** The shop's plan state takes claims. */
  open: boolean;
  member: boolean;
  /** The customer's claims of this offer, oldest first. */
  claims: readonly { id: string; confirmed: boolean }[];
  perCustomer: number;
  stockLimit: number | null;
  claimedCount: number;
};

export type ClaimStep =
  | { kind: "claim" | "join" | "used" | "all-claimed" | "paused" }
  /** An unused claim: its code can be shown again. */
  | { kind: "show"; claimId: string };

export function claimStep(f: ClaimFacts): ClaimStep {
  if (!f.open) return { kind: "paused" };
  const unused = f.claims.find((c) => !c.confirmed);
  if (unused) return f.member ? { kind: "show", claimId: unused.id } : { kind: "join" };
  if (f.claims.length >= f.perCustomer) return { kind: "used" };
  if (f.stockLimit !== null && f.claimedCount >= f.stockLimit) return { kind: "all-claimed" };
  return { kind: f.member ? "claim" : "join" };
}

/** An offer's limits as its page says them: "One per customer · 50 in total". */
export function limitsText(o: { claimsPerCustomer: number; stockLimit: number | null }): string {
  const each =
    o.claimsPerCustomer === 1
      ? "One per customer"
      : `Up to ${String(o.claimsPerCustomer)} per customer`;
  return o.stockLimit === null
    ? each
    : `${each} · ${o.stockLimit.toLocaleString("en-GB")} in total`;
}

export type ClaimState = "ready" | "used" | "expired" | "gone" | "left";

/** One claim in the customer's list. `offer` is null once it was removed. */
export function claimState(
  c: {
    confirmedAt: Date | null;
    member: boolean;
    offer: { status: OfferStatus; endsAt: Date | null } | null;
  },
  now: Date,
): ClaimState {
  if (c.confirmedAt) return "used";
  if (!c.offer || c.offer.status === "removed") return "gone";
  const over = !c.offer.endsAt || c.offer.endsAt.getTime() <= now.getTime();
  if (c.offer.status !== "live" || over) return "expired";
  return c.member ? "ready" : "left";
}
