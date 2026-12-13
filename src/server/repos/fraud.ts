import "server-only";
import { and, count, eq, gte, isNull, lt, lte, or, sql } from "drizzle-orm";
import { parseFlagEvidence } from "@/lib/fraud/details";
import type { WindowEntityKind } from "@/lib/fraud/entity";
import { flagSeverity } from "@/lib/fraud/severity";
import { addDays, londonDayStart } from "@/lib/time";
import type { ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  fraudAwardEvents,
  fraudCursors,
  fraudCustomerDays,
  fraudFlags,
  fraudShopAwardDays,
  fraudStaffCustomerWeeks,
  ledgerEntries,
  memberships,
  pointRequests,
  receipts,
  referrals,
  shopStaff,
} from "@/server/db/schema";
import { inShop, withScope } from "./_base";

/** Who took part in one approved award, as its shop's team sees it (RLS on all three tables). */
export type AwardParties = {
  receiptId: string;
  shopId: string;
  requestId: string;
  membershipId: string;
  customerId: string;
  approverId: string;
  /** The staff member whose over-limit approval sent it to the owner (null when it wasn't routed). */
  routerId: string | null;
  /** P4-08: the award's gold (its `earn` row; bonuses aren't awards) and when it was made (the receipt's time). */
  gold: number;
  awardedAt: Date;
};

/**
 * The parties of an award for the fraud rules (P1-12): the receipt, its request and its membership, joined
 * under the team's scope, with the approver and, for an award routed to the owner, the staff member who routed
 * it (the rules check both). The receipt must belong to `requestId` and the request must be approved with a
 * recorded approver; anything else (another shop's receipt, a deactivated team member, a payload naming another
 * request) reads as null.
 */
export async function readAwardParties(
  scope: ShopScope,
  ids: { receiptId: string; requestId: string },
): Promise<AwardParties | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        receiptId: receipts.id,
        shopId: receipts.shopId,
        requestId: pointRequests.id,
        membershipId: memberships.id,
        customerId: memberships.userId,
        approverId: pointRequests.decidedBy,
        routerId: pointRequests.routedBy,
        gold: sql<number>`coalesce(${ledgerEntries.points}, 0)`.mapWith(Number),
        awardedAt: receipts.createdAt,
      })
      .from(receipts)
      .innerJoin(pointRequests, eq(pointRequests.id, receipts.requestId))
      .innerJoin(memberships, eq(memberships.id, receipts.membershipId))
      // The earn row by its unique idempotency key (one index probe, never a ledger scan). The key is built here,
      // not from `point_requests.id` in SQL: under RLS `uuid::text` isn't leakproof, so the planner may not push
      // that join key into the policy-guarded ledger scan and read all of it (C-312, KI-358: p95 79 s on staging).
      // Lower case: the key holds Postgres's canonical uuid text, and a job payload's uuid may come in upper case.
      .leftJoin(
        ledgerEntries,
        eq(ledgerEntries.idempotencyKey, `${ids.requestId.toLowerCase()}:earn`),
      )
      .where(
        inShop(
          receipts.shopId,
          scope,
          eq(receipts.id, ids.receiptId),
          eq(pointRequests.id, ids.requestId),
          eq(pointRequests.shopId, scope.shopId),
          eq(pointRequests.status, "approved"),
        ),
      )
      .limit(1),
  );
  if (!row?.approverId) return null;
  return { ...row, approverId: row.approverId };
}

export type NewFraudFlag = {
  rule: string;
  /**
   * P3-11: a referral flag names the friend's membership (join) or the referral (screen, reversal). P4-07: a refused
   * game score names the player's UK day (`game_player_day`, a name-based id of the user and day; both in the details).
   * P4-08: a far request names the request; the counting rules name their window (`windowEntityId`).
   */
  entity: "receipt" | "membership" | "referral" | "request" | WindowEntityKind;
  entityId: string;
  /** Ids and counts only (ARCHITECTURE §4: no personal data in a flag); checked against the rule's allow-list. */
  details: Record<string, string | number>;
};

/** A flag's dedupe key (one row per rule and entity, ever). */
export type FlagKey = Pick<NewFraudFlag, "rule" | "entity" | "entityId">;

/**
 * Records a rule hit for the fraud monitor (worker only: moz_app can't write fraud_flags, migration 0029).
 * One flag per rule and entity: a retry or a second run finds the existing row. Returns whether it is new.
 * P4-08: the details must pass the rule's allow-list (`parseFlagEvidence` throws before the insert on a name, an
 * email, a coordinate, a hash or an unknown key), and the severity comes from the same evidence (`flagSeverity`).
 */
export async function recordFraudFlag(
  scope: SystemScope,
  flag: NewFraudFlag,
  tx: Transaction,
): Promise<boolean> {
  const evidence = parseFlagEvidence(flag.rule, flag.details);
  const inserted = await withScope(
    scope,
    (q) =>
      q
        .insert(fraudFlags)
        .values({
          ...flag,
          // The allow-list's parsed object (optional keys absent, never undefined).
          details: evidence.details as Record<string, string | number>,
          severity: flagSeverity(evidence),
        })
        .onConflictDoNothing({
          target: [fraudFlags.rule, fraudFlags.entity, fraudFlags.entityId],
        })
        .returning({ id: fraudFlags.id }),
    tx,
  );
  return inserted.length === 1;
}

/** C-101: flags among `keys` whose `fraud.flag` alert hasn't gone out (new ones, or a crash before the stamp). */
export async function unalertedFlags(
  scope: SystemScope,
  keys: readonly FlagKey[],
): Promise<{ id: string; rule: string; severity: "low" | "medium" | "high" }[]> {
  if (keys.length === 0) return [];
  return withScope(scope, (q) =>
    q
      .select({ id: fraudFlags.id, rule: fraudFlags.rule, severity: fraudFlags.severity })
      .from(fraudFlags)
      .where(
        and(
          isNull(fraudFlags.alertedAt),
          or(
            ...keys.map((k) =>
              and(
                eq(fraudFlags.rule, k.rule),
                eq(fraudFlags.entity, k.entity),
                eq(fraudFlags.entityId, k.entityId),
              ),
            ),
          ),
        ),
      ),
  );
}

/**
 * P4-C close (code review MEDIUM 6): flags whose `fraud.flag` alert still hasn't gone out `olderThanMs` after they were
 * raised (their job's retries ran out while email was down), oldest first, at most `limit`, as dedupe keys for
 * `alertFlags`. A small set (a stamp-less flag is rare), read by the device sweep's re-alert pass.
 */
export async function staleUnalertedFlags(
  scope: SystemScope,
  olderThanMs: number,
  limit: number,
): Promise<FlagKey[]> {
  return withScope(scope, (q) =>
    q
      .select({
        rule: fraudFlags.rule,
        // The stored entity is one of the kinds the flag was recorded with (the table's CHECK).
        entity: sql<FlagKey["entity"]>`${fraudFlags.entity}`,
        entityId: fraudFlags.entityId,
      })
      .from(fraudFlags)
      .where(
        and(
          isNull(fraudFlags.alertedAt),
          sql`${fraudFlags.createdAt} < now() - make_interval(secs => ${olderThanMs / 1000})`,
        ),
      )
      .orderBy(fraudFlags.createdAt, fraudFlags.id)
      .limit(limit),
  );
}

/** C-101: the alert went out (or was batched): stamp it so a retry doesn't raise it again. */
export async function markFlagAlerted(scope: SystemScope, flagId: string): Promise<void> {
  await withScope(scope, (q) =>
    q
      .update(fraudFlags)
      .set({ alertedAt: sql`now()` })
      .where(and(eq(fraudFlags.id, flagId), isNull(fraudFlags.alertedAt))),
  );
}

// ── P4-08 award rules: the replay marker and the incremental aggregates (worker only, RLS forced) ────────────────

/** The replay marker: true when this receipt's counters haven't moved yet (and now will, in `tx`). */
export async function markAwardProcessed(
  scope: SystemScope,
  receiptId: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .insert(fraudAwardEvents)
        .values({ receiptId })
        .onConflictDoNothing({ target: fraudAwardEvents.receiptId })
        .returning({ receiptId: fraudAwardEvents.receiptId }),
    tx,
  );
  return rows.length === 1;
}

/** Rule 1's baseline: the shop's awards and gold from `fromDay` to `toDay` (≤ 31 rows by primary-key range). */
export async function readShopAwardWindow(
  scope: SystemScope,
  shopId: string,
  fromDay: string,
  toDay: string,
  tx: Transaction,
): Promise<{ awards: number; gold: number }> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          awards: sql<number>`coalesce(sum(${fraudShopAwardDays.n}), 0)`.mapWith(Number),
          gold: sql<number>`coalesce(sum(${fraudShopAwardDays.sumGold}), 0)`.mapWith(Number),
        })
        .from(fraudShopAwardDays)
        .where(
          and(
            eq(fraudShopAwardDays.shopId, shopId),
            gte(fraudShopAwardDays.ukDay, fromDay),
            lte(fraudShopAwardDays.ukDay, toDay),
          ),
        ),
    tx,
  );
  return { awards: row?.awards ?? 0, gold: row?.gold ?? 0 };
}

/** Adds one award and its gold to the shop's UK day. */
export async function addShopAward(
  scope: SystemScope,
  a: { shopId: string; ukDay: string; gold: number },
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .insert(fraudShopAwardDays)
        .values({ shopId: a.shopId, ukDay: a.ukDay, n: 1, sumGold: a.gold })
        .onConflictDoUpdate({
          target: [fraudShopAwardDays.shopId, fraudShopAwardDays.ukDay],
          set: {
            n: sql`${fraudShopAwardDays.n} + 1`,
            sumGold: sql`${fraudShopAwardDays.sumGold} + ${a.gold}`,
          },
        }),
    tx,
  );
}

/** Rule 2: +1 award for the customer's UK day; the new count (atomic: two jobs get 10 and 11, never 11 twice). */
export async function bumpCustomerDay(
  scope: SystemScope,
  a: { userId: string; ukDay: string },
  tx: Transaction,
): Promise<number> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .insert(fraudCustomerDays)
        .values({ userId: a.userId, ukDay: a.ukDay, n: 1 })
        .onConflictDoUpdate({
          target: [fraudCustomerDays.userId, fraudCustomerDays.ukDay],
          set: { n: sql`${fraudCustomerDays.n} + 1` },
        })
        .returning({ n: fraudCustomerDays.n }),
    tx,
  );
  if (!row) throw new Error("fraud_customer_days: no row returned");
  return row.n;
}

/** Rule 3: +1 award by one team member to one customer at one shop in the ISO week; the new count. */
export async function bumpStaffCustomerWeek(
  scope: SystemScope,
  a: { staffUserId: string; customerUserId: string; shopId: string; weekStart: string },
  tx: Transaction,
): Promise<number> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .insert(fraudStaffCustomerWeeks)
        .values({ ...a, n: 1 })
        .onConflictDoUpdate({
          target: [
            fraudStaffCustomerWeeks.staffUserId,
            fraudStaffCustomerWeeks.customerUserId,
            fraudStaffCustomerWeeks.shopId,
            fraudStaffCustomerWeeks.weekStart,
          ],
          set: { n: sql`${fraudStaffCustomerWeeks.n} + 1` },
        })
        .returning({ n: fraudStaffCustomerWeeks.n }),
    tx,
  );
  if (!row) throw new Error("fraud_staff_customer_weeks: no row returned");
  return row.n;
}

/** Rule 5 (C-98): the customer's active team role at the awarding shop, or null (one index probe). */
export async function readTeamRole(
  scope: SystemScope,
  shopId: string,
  userId: string,
): Promise<"owner" | "staff" | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ role: shopStaff.role })
      .from(shopStaff)
      .where(
        and(eq(shopStaff.shopId, shopId), eq(shopStaff.userId, userId), eq(shopStaff.active, true)),
      )
      .limit(1),
  );
  return row ? (row.role === "owner" ? "owner" : "staff") : null;
}

/**
 * Rule 9: the referral this receipt paid (if any) and how many referrals its referrer qualified on that UK day
 * (index `referrals_receipt_idx`, then `referrals_referrer_decided_idx` by range). Null when no referral paid.
 */
export async function readReferralVelocity(
  scope: SystemScope,
  receiptId: string,
  ukDay: string,
): Promise<{ referrerMembershipId: string; referrerUserId: string; qualified: number } | null> {
  return withScope(scope, async (q) => {
    const [paid] = await q
      .select({
        referrerMembershipId: referrals.referrerMembershipId,
        referrerUserId: memberships.userId,
      })
      .from(referrals)
      .innerJoin(memberships, eq(memberships.id, referrals.referrerMembershipId))
      .where(and(eq(referrals.receiptId, receiptId), eq(referrals.status, "rewarded")))
      .limit(1);
    if (!paid) return null;
    // The UK day's bounds (midday UTC always falls on that London date, BST or not).
    const from = londonDayStart(new Date(`${ukDay}T12:00:00Z`));
    const to = londonDayStart(new Date(`${addDays(ukDay, 1)}T12:00:00Z`));
    const [row] = await q
      .select({ n: count() })
      .from(referrals)
      .where(
        and(
          eq(referrals.referrerMembershipId, paid.referrerMembershipId),
          eq(referrals.status, "rewarded"),
          gte(referrals.decidedAt, from),
          lt(referrals.decidedAt, to),
        ),
      );
    return { ...paid, qualified: row?.n ?? 0 };
  });
}

// ── P4-08 the device sweep's bookmark (S8) ────────────────────────────────────────────────────────────────────

/** A keyset bookmark; the time is Postgres's own text (microseconds kept: a JS Date would drop them). */
export type FraudCursor = { createdAt: string; id: string };

export async function readFraudCursor(
  scope: SystemScope,
  name: string,
): Promise<FraudCursor | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        createdAt: sql<string | null>`${fraudCursors.cursorCreatedAt}::text`,
        id: fraudCursors.cursorId,
      })
      .from(fraudCursors)
      .where(eq(fraudCursors.name, name))
      .limit(1),
  );
  return row?.createdAt && row.id ? { createdAt: row.createdAt, id: row.id } : null;
}

export async function writeFraudCursor(
  scope: SystemScope,
  name: string,
  at: FraudCursor,
  tx: Transaction,
): Promise<void> {
  const createdAt = sql`${at.createdAt}::timestamptz`;
  await withScope(
    scope,
    (q) =>
      q
        .insert(fraudCursors)
        .values({ name, cursorCreatedAt: createdAt, cursorId: at.id })
        .onConflictDoUpdate({
          target: fraudCursors.name,
          set: { cursorCreatedAt: createdAt, cursorId: at.id },
        }),
    tx,
  );
}
