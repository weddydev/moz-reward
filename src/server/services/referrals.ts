import "server-only";
import { newId } from "@/lib/id";
import { type AttributionOutcome, attributionFlag, normaliseReferralCode } from "@/lib/referrals";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { writeOutbox } from "@/server/jobs/outbox";
import { attributeOwnMembership, ownReferralCode } from "@/server/repos/referrals";

/**
 * Refer a friend (P3-11; PRODUCT §4, §10; plan docs/plans/P3-11.md). The join calls `attributeAtJoin` in its own
 * transaction for a membership it has just created; the member's invite card calls `ownInviteCode`.
 */

/**
 * The friend's join carried a code (`?ref=` on the shop's landing page). Only a first join reaches here (the caller
 * passes the membership it created; a rejoin never does: C-72), and the database checks it again. Attributed → the
 * worker screens the pair for a shared device; an unknown code, another shop's code or the member's own code → a
 * fraud flag, and the join goes on exactly as without a code (nothing tells the caller which case it was).
 */
export async function attributeAtJoin(
  scope: CustomerScope,
  input: { code: string; membershipId: string },
  tx: Transaction,
): Promise<AttributionOutcome> {
  const code = normaliseReferralCode(input.code);
  const referralId = newId();
  const outcome: AttributionOutcome = code
    ? await attributeOwnMembership(
        scope,
        { referralId, code, membershipId: input.membershipId },
        tx,
      )
    : "unknown";
  if (outcome === "attributed") {
    await writeOutbox(scope, tx, "fraud", "referral-screen", { referralId });
  }
  const rule = attributionFlag(outcome);
  if (rule) {
    await writeOutbox(scope, tx, "fraud", "referral-flag", {
      entity: "membership",
      membershipId: input.membershipId,
      rule,
    });
  }
  return outcome;
}

/** The caller's invite code for a shop they're a current member of (created on first use), or null. */
export function ownInviteCode(
  scope: CustomerScope,
  shopId: string,
  tx: Transaction,
): Promise<string | null> {
  return ownReferralCode(scope, shopId, tx);
}
