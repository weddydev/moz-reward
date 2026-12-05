import { describe, expect, it } from "vitest";
import { REDEEM } from "@/lib/loyalty/redeem";
import { attemptWeight, REDEEM_GUARD } from "@/server/security/redeem-guard";

/**
 * P2-16 (P1-16 security review LOW 4): the guard refuses before it knows the code is right, so with enough live
 * codes in one shop every confirm is refused. Pinned here (DECISIONS 5 Dec 2026): a team member's share refuses
 * every confirm from 233 live codes, the shop's budget from 700. Not reachable without that many unredeemed
 * rewards at one shop; a change to the budget, share or weight moves these numbers on purpose, not by accident.
 */
describe("[P2-16] redeem guard ceilings", () => {
  const refusedByShare = (live: number) => attemptWeight(live) > REDEEM_GUARD.staffShare;
  const refusedByShop = (live: number) => attemptWeight(live) > REDEEM.shopGuessBudget;

  it("[P2-16] one attempt weighs max(live, 1) + 1", () => {
    expect(attemptWeight(0)).toBe(2);
    expect(attemptWeight(1)).toBe(2);
    expect(attemptWeight(10)).toBe(11);
  });

  it("[P2-16] a team member's share refuses every confirm from 233 live codes", () => {
    expect(REDEEM_GUARD.staffShare).toBe(233);
    expect(refusedByShare(232)).toBe(false);
    expect(refusedByShare(233)).toBe(true);
  });

  it("[P2-16] the shop's budget refuses every confirm from 700 live codes", () => {
    expect(REDEEM.shopGuessBudget).toBe(700);
    expect(refusedByShop(699)).toBe(false);
    expect(refusedByShop(700)).toBe(true);
  });
});
