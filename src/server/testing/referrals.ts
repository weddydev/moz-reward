import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { testOwnerDb as db } from "@/server/db/client";
import { outbox, referralSettings, referrals } from "@/server/db/schema";

/**
 * P3-11 test hooks (APP_ENV=test). E2E has no worker and the web process no system pool (P0-20).
 */

/** The shop's referral bonus (gold each side), as the owner's save stores it; null turns referrals off. */
export async function setReferralBonus(shopId: string, bonusGold: number | null): Promise<void> {
  await db()
    .insert(referralSettings)
    .values({ shopId, bonusGold })
    .onConflictDoUpdate({ target: referralSettings.shopId, set: { bonusGold } });
}

/**
 * The worker's `fraud:referral-screen` for the shop's queued screens, with a clean verdict: every browser of an E2E
 * run shares one machine (the same IP and user agent), so the real screen would always find a shared device. The
 * real screen and its flag are covered by tests/integration/referrals.test.ts. The move runs as `moz_worker`, so the
 * referrals guard checks it exactly as it checks the worker's (pending → eligible, stamped now); then the outbox rows
 * are marked done. Returns the referrals it screened.
 */
export async function runReferralScreens(shopId: string): Promise<string[]> {
  const queued = await db()
    .select({ id: outbox.id, referralId: referrals.id })
    .from(outbox)
    .innerJoin(referrals, sql`${referrals.id}::text = ${outbox.payload} -> 'data' ->> 'referralId'`)
    .where(
      and(
        eq(outbox.queue, "fraud"),
        eq(outbox.jobName, "referral-screen"),
        isNull(outbox.dispatchedAt),
        eq(referrals.shopId, shopId),
      ),
    );
  if (queued.length === 0) return [];
  const screened = await db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE moz_worker`);
    return tx
      .update(referrals)
      .set({ status: "eligible", screenedAt: sql`now()` })
      .where(
        and(
          inArray(
            referrals.id,
            queued.map((q) => q.referralId),
          ),
          eq(referrals.status, "pending"),
        ),
      )
      .returning({ id: referrals.id });
  });
  await db()
    .update(outbox)
    .set({ dispatchedAt: sql`now()`, completedAt: sql`now()` })
    .where(
      inArray(
        outbox.id,
        queued.map((q) => q.id),
      ),
    );
  return screened.map((r) => r.id);
}
