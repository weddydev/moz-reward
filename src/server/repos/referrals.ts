import "server-only";
import { and, count, eq, gt, gte, isNull, sql } from "drizzle-orm";
import {
  ATTRIBUTION_OUTCOMES,
  type AttributionOutcome,
  generateReferralCode,
  type ReferralStatus,
  type ReferrerOutcome,
} from "@/lib/referrals";
import type { CustomerScope, ShopReadScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { memberships, referralCodes, referralSettings, referrals } from "@/server/db/schema";
import { inShop, ownedBy, withScope } from "./_base";
import { dbScopeOf, inWriterShop, type LedgerWriter } from "./approvals";

/**
 * Refer a friend reads and writes (P3-11; migration 0108; plan docs/plans/P3-11.md). The friend's attribution goes
 * through `referral_attribute` (SECURITY DEFINER): a customer can't read another member's code, and the database
 * decides whether the membership is new. Every other write runs under the caller's RLS and the referrals guard.
 */

/**
 * Attributes the caller's membership, created in this transaction, to the member whose code it is. One statement;
 * the answer is an outcome code only (the referrer's identity stays in the database).
 */
export async function attributeOwnMembership(
  scope: CustomerScope,
  input: { referralId: string; code: string; membershipId: string },
  tx: Transaction,
): Promise<AttributionOutcome> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ outcome: string }>(
        sql`SELECT public.referral_attribute(${input.referralId}::uuid, ${input.code}, ${input.membershipId}::uuid) AS outcome`,
      ),
    tx,
  );
  const outcome = [...rows][0]?.outcome;
  if (!(ATTRIBUTION_OUTCOMES as readonly string[]).includes(outcome ?? ""))
    throw new Error(`referral_attribute: unexpected outcome ${String(outcome)}`);
  return outcome as AttributionOutcome;
}

/** The caller's current membership of `shopId` (id), or null when they aren't a member now. */
async function ownCurrentMembership(
  scope: CustomerScope,
  shopId: string,
  tx?: Transaction,
): Promise<string | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ id: memberships.id })
        .from(memberships)
        .where(
          ownedBy(
            memberships.userId,
            scope,
            eq(memberships.shopId, shopId),
            isNull(memberships.leftAt),
          ),
        )
        .limit(1),
    tx,
  );
  return row?.id ?? null;
}

/**
 * The caller's invite code for `shopId` if they already have one (a read: the shop page renders it without writing),
 * or null when they have none yet or aren't a current member.
 */
export async function readOwnReferralCode(
  scope: CustomerScope,
  shopId: string,
): Promise<string | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ code: referralCodes.code })
      .from(referralCodes)
      .innerJoin(memberships, eq(memberships.id, referralCodes.membershipId))
      .where(
        and(
          ownedBy(memberships.userId, scope),
          eq(memberships.shopId, shopId),
          isNull(memberships.leftAt),
        ),
      )
      .limit(1),
  );
  return row?.code ?? null;
}

/**
 * The caller's invite code for `shopId`, created on first use (one per membership: the unique indexes decide, a
 * parallel call finds the other's code). Null when they aren't a current member.
 */
export async function ownReferralCode(
  scope: CustomerScope,
  shopId: string,
  tx: Transaction,
  generate: () => string = generateReferralCode,
): Promise<string | null> {
  const membershipId = await ownCurrentMembership(scope, shopId, tx);
  if (!membershipId) return null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = await withScope(
      scope,
      (q) =>
        q
          .select({ code: referralCodes.code })
          .from(referralCodes)
          .where(eq(referralCodes.membershipId, membershipId))
          .limit(1),
      tx,
    );
    if (existing[0]) return existing[0].code;
    // ON CONFLICT DO NOTHING covers both unique indexes: a code collision (≈ never at 49 bits) tries a new code; a
    // parallel call that created this membership's code first is read back on the next pass.
    await withScope(
      scope,
      (q) =>
        q
          .insert(referralCodes)
          .values({ shopId, membershipId, code: generate() })
          .onConflictDoNothing(),
      tx,
    );
  }
  throw new Error("ownReferralCode: no code after 5 attempts");
}

export type OwnRefereeReferral = { id: string; shopId: string; status: ReferralStatus };

/** A referral in which the caller is the friend (the device screen's visibility check under the joiner's scope). */
export async function readOwnRefereeReferral(
  scope: CustomerScope,
  referralId: string,
): Promise<OwnRefereeReferral | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ id: referrals.id, shopId: referrals.shopId, status: referrals.status })
      .from(referrals)
      .innerJoin(memberships, eq(memberships.id, referrals.refereeMembershipId))
      .where(and(eq(referrals.id, referralId), ownedBy(memberships.userId, scope)))
      .limit(1),
  );
  return row ?? null;
}

/** Whether `membershipId` is the caller's own (a join flag's visibility check under the joiner's scope). */
export async function isOwnMembership(
  scope: CustomerScope,
  membershipId: string,
): Promise<{ shopId: string } | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ shopId: memberships.shopId })
      .from(memberships)
      .where(ownedBy(memberships.userId, scope, eq(memberships.id, membershipId)))
      .limit(1),
  );
  return row ?? null;
}

export type ReferralParties = {
  shopId: string;
  status: ReferralStatus;
  referrerUserId: string;
  refereeUserId: string;
};

/** The two accounts behind a referral, for the worker's device screen (system scope; ids only). */
export async function readReferralParties(
  scope: SystemScope,
  referralId: string,
): Promise<ReferralParties | null> {
  const rows = await withScope(scope, (q) =>
    q.execute<{
      shop_id: string;
      status: ReferralStatus;
      referrer_user_id: string;
      referee_user_id: string;
    }>(sql`
      SELECT f.shop_id, f.status, a.user_id AS referrer_user_id, b.user_id AS referee_user_id
        FROM public.referrals f
        JOIN public.memberships a ON a.id = f.referrer_membership_id
        JOIN public.memberships b ON b.id = f.referee_membership_id
       WHERE f.id = ${referralId}::uuid`),
  );
  const row = [...rows][0];
  if (!row) return null;
  return {
    shopId: row.shop_id,
    status: row.status,
    referrerUserId: row.referrer_user_id,
    refereeUserId: row.referee_user_id,
  };
}

/**
 * The device screen's verdict on a `pending` referral (worker, in its transaction): `eligible`, or `rejected` for a
 * shared device. Returns false when it was no longer pending (a retry after a commit), so the flag is written once.
 */
export async function screenReferral(
  scope: SystemScope,
  referralId: string,
  verdict: { sharedDevice: boolean },
  tx: Transaction,
): Promise<boolean> {
  const updated = await withScope(
    scope,
    (q) =>
      q
        .update(referrals)
        .set({
          status: verdict.sharedDevice ? "rejected" : "eligible",
          rejectReason: verdict.sharedDevice ? "same_device" : null,
          screenedAt: sql`now()`,
        })
        .where(and(eq(referrals.id, referralId), eq(referrals.status, "pending")))
        .returning({ id: referrals.id }),
    tx,
  );
  return updated.length === 1;
}

/** The shop's referral bonus (gold each side), or null when referrals are off. Team, view-as or member reads. */
export async function readReferralBonus(
  scope: ShopReadScope | CustomerScope,
  shopId: string,
  tx?: Transaction,
): Promise<number | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ bonusGold: referralSettings.bonusGold })
        .from(referralSettings)
        .where(
          scope.kind === "customer"
            ? eq(referralSettings.shopId, shopId)
            : inShop(referralSettings.shopId, scope),
        )
        .limit(1),
    tx,
  );
  return row?.bonusGold ?? null;
}

/** A rewarded referral of the scoped shop with its qualifying receipt (the reversal flag's visibility check). */
export async function readRewardedReferral(
  scope: ShopReadScope,
  referralId: string,
): Promise<{ shopId: string; receiptId: string } | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ shopId: referrals.shopId, receiptId: referrals.receiptId })
      .from(referrals)
      .where(
        inShop(
          referrals.shopId,
          scope,
          eq(referrals.id, referralId),
          eq(referrals.status, "rewarded"),
        ),
      )
      .limit(1),
  );
  return row?.receiptId ? { shopId: row.shopId, receiptId: row.receiptId } : null;
}

/**
 * Serialises a shop's referral setting against its approvals until the transaction ends: the owner's save takes the
 * lock exclusive, an approval that pays or lapses a referral takes it shared before it reads the setting, so the
 * bonus an approval reads is still the setting in force when the referrals guard checks it at the update.
 */
export async function lockReferralSetting(
  scope: ShopScope,
  mode: "save" | "approval",
  tx: Transaction,
): Promise<void> {
  const key = `referral_settings:${scope.shopId}`;
  await withScope(
    scope,
    (q) =>
      q.execute(
        mode === "save"
          ? sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
          : sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`,
      ),
    tx,
  );
}

/** Sets the scoped shop's referral bonus (owner; RLS and the CHECK are the walls). Returns the previous value. */
export async function upsertReferralBonus(
  scope: ShopScope,
  bonusGold: number | null,
  tx: Transaction,
): Promise<{ previous: number | null }> {
  const previous = await readReferralBonus(scope, scope.shopId, tx);
  await withScope(
    scope,
    (q) =>
      q
        .insert(referralSettings)
        .values({ shopId: scope.shopId, bonusGold })
        .onConflictDoUpdate({
          target: referralSettings.shopId,
          set: { bonusGold, updatedAt: sql`now()` },
        }),
    tx,
  );
  return { previous };
}

export type RefereeReferral = { id: string; status: ReferralStatus; referrerMembershipId: string };

/**
 * The friend's referral, locked (FOR UPDATE) for the approval deciding it. The caller already holds the friend's
 * membership lock, so two approvals of one friend take it in turn and the second sees the first one's outcome.
 */
export async function lockRefereeReferral(
  scope: ShopScope,
  refereeMembershipId: string,
  tx: Transaction,
): Promise<RefereeReferral | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          id: referrals.id,
          status: referrals.status,
          referrerMembershipId: referrals.referrerMembershipId,
        })
        .from(referrals)
        .where(
          inShop(referrals.shopId, scope, eq(referrals.refereeMembershipId, refereeMembershipId)),
        )
        .limit(1)
        .for("update"),
    tx,
  );
  return row ?? null;
}

/**
 * The referrer's paid bonuses at this shop since `from` (the UK month's start): the cap's count. Read after the
 * referrer's membership lock, so concurrent approvals for two friends of one referrer count each other.
 */
export async function countPaidReferrerBonuses(
  scope: ShopScope,
  referrerMembershipId: string,
  from: Date,
  tx: Transaction,
): Promise<number> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ n: count() })
        .from(referrals)
        .where(
          inShop(
            referrals.shopId,
            scope,
            eq(referrals.referrerMembershipId, referrerMembershipId),
            eq(referrals.status, "rewarded"),
            gt(referrals.referrerGold, 0),
            gte(referrals.decidedAt, from),
          ),
        ),
    tx,
  );
  return row?.n ?? 0;
}

export type ReferralDecision =
  | {
      status: "rewarded";
      refereeGold: number;
      referrerGold: number;
      referrerOutcome: ReferrerOutcome;
      requestId: string;
      receiptId: string;
    }
  | { status: "lapsed"; requestId: string };

/**
 * Closes an eligible referral at the approval of the friend's request, as the approving team member, now (the
 * referrals guard checks the request, the setting, the referrer and the cap again).
 */
export async function closeReferral(
  scope: ShopScope,
  referralId: string,
  decision: ReferralDecision,
  tx: Transaction,
): Promise<void> {
  const fields =
    decision.status === "rewarded"
      ? {
          refereeGold: decision.refereeGold,
          referrerGold: decision.referrerGold,
          referrerOutcome: decision.referrerOutcome,
          receiptId: decision.receiptId,
        }
      : {};
  const updated = await withScope(
    scope,
    (q) =>
      q
        .update(referrals)
        .set({
          status: decision.status,
          requestId: decision.requestId,
          decidedBy: scope.userId,
          decidedAt: sql`now()`,
          ...fields,
        })
        .where(
          inShop(
            referrals.shopId,
            scope,
            eq(referrals.id, referralId),
            eq(referrals.status, "eligible"),
          ),
        )
        .returning({ id: referrals.id }),
    tx,
  );
  if (updated.length !== 1) throw new Error("closeReferral: the referral was not eligible");
}

/** The rewarded referral whose qualifying award was this receipt, or null (the reversal's flag). */
export async function referralQualifiedBy(
  writer: LedgerWriter,
  receiptId: string,
  tx: Transaction,
): Promise<string | null> {
  const [row] = await withScope(
    dbScopeOf(writer),
    (q) =>
      q
        .select({ id: referrals.id })
        .from(referrals)
        .where(
          inWriterShop(
            referrals.shopId,
            writer,
            eq(referrals.receiptId, receiptId),
            eq(referrals.status, "rewarded"),
          ),
        )
        .limit(1),
    tx,
  );
  return row?.id ?? null;
}
