import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { MemberId } from "@/lib/brand";
import {
  CUSTOMER_PAGE_MAX,
  type CustomerCursor,
  type CustomerSegment,
  type CustomerSort,
} from "@/lib/customers";
import { londonMonthStart } from "@/lib/time";
import type { ShopScope, ShopReadScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { memberNotes, shopStaff } from "@/server/db/schema";
import type { CustomerSearch } from "@/server/services/customer-search";
import { inShop, withScope } from "./_base";

/**
 * The Customers page reads (P2-03, PRODUCT §14). Every member row comes from the SECURITY DEFINER functions of
 * migration 0040 under the session's shop scope (the shop is never a parameter; the functions re-check the live
 * team role and refuse bad sizes). Phone material never passes through here except the sealed number of a logged
 * reveal (`revealPhoneSealed`), which the reveal service opens.
 */

/**
 * One directory row; it goes to the shop's browser, so the member's account id isn't in it (`CustomerProfileRow`).
 * An erased member ("Former member") has no name and no member ID.
 */
export type CustomerRow = {
  membershipId: string;
  name: string | null;
  memberId: MemberId | null;
  erased: boolean;
  joinedAt: Date;
  /** Set for a member who left: shown as left, progress frozen. */
  leftAt: Date | null;
  visits: number;
  lastVisitAt: Date | null;
  progressGold: number;
  ingotsCompleted: number;
  tier: "bronze" | "silver" | "gold";
  /** Size of the ingot being filled (the shop's programme version when it started); null without a programme. */
  ingotSize: number | null;
  /** null = not asked yet (the join flow asks); a column of the table, never of the export. */
  marketingOptIn: boolean | null;
  /** Approved spend, all time, without reversed receipts. */
  totalSpendPence: number;
  /** Whether any approved visit recorded an amount, reversed or not; only `readCustomer` asks (the profile). */
  hasAmounts?: boolean;
  cursor: CustomerCursor;
};

/** One member as the profile page and the note service read it: server only, with the account id. */
export type CustomerProfileRow = CustomerRow & { memberUserId: string };

type DirectoryRecord = {
  membership_id: string;
  member_user_id: string;
  full_name: string | null;
  member_id: string | null;
  erased: boolean;
  joined_at: string | Date;
  left_at: string | Date | null;
  visits: number;
  last_visit_at: string | Date | null;
  progress_gold: number;
  ingots_completed: number;
  tier: CustomerRow["tier"];
  ingot_size: number | null;
  marketing_opt_in: boolean | null;
  total_spend_pence: string | number;
  sort_num: string | number;
};

const toDate = (v: string | Date): Date => (v instanceof Date ? v : new Date(v));

function toRow(r: DirectoryRecord): CustomerRow {
  return {
    membershipId: r.membership_id,
    name: r.full_name,
    memberId: r.member_id as MemberId | null,
    erased: r.erased,
    joinedAt: toDate(r.joined_at),
    leftAt: r.left_at === null ? null : toDate(r.left_at),
    visits: r.visits,
    lastVisitAt: r.last_visit_at === null ? null : toDate(r.last_visit_at),
    progressGold: r.progress_gold,
    ingotsCompleted: r.ingots_completed,
    tier: r.tier,
    ingotSize: r.ingot_size,
    marketingOptIn: r.marketing_opt_in,
    totalSpendPence: Number(r.total_spend_pence),
    cursor: { num: String(r.sort_num), id: r.membership_id },
  };
}

export type DirectoryQuery = {
  now: Date;
  segment: CustomerSegment;
  sort: CustomerSort;
  search: CustomerSearch | null;
  after: CustomerCursor | null;
  limit: number;
};

export type DirectoryPage = { rows: CustomerRow[]; next: CustomerCursor | null };

/**
 * One page of the scoped shop's members (keyset: `next` is the cursor of the last row when a further page may
 * exist). A phone search finds the members through the blind index first (`shop_members_by_phone_hash`, its own
 * definer owner) and then lists only those.
 */
export async function readCustomerDirectory(
  scope: ShopReadScope,
  query: DirectoryQuery,
  tx?: Transaction,
): Promise<DirectoryPage> {
  const limit = Math.min(Math.max(1, Math.trunc(query.limit)), CUSTOMER_PAGE_MAX);
  const search = query.search;
  return withScope(
    scope,
    async (q) => {
      if (search?.kind === "short") return { rows: [], next: null };
      let only: string[] | null = null;
      if (search?.kind === "phone") {
        const hits = await q.execute<{ membership_id: string }>(
          sql`SELECT membership_id FROM public.shop_members_by_phone_hash(${search.phoneHash})`,
        );
        only = [...hits].map((h) => h.membership_id);
        if (only.length === 0) return { rows: [], next: null };
      }
      const text = search?.kind === "text" ? search : null;
      const rows = await q.execute<DirectoryRecord>(
        sql`SELECT * FROM public.shop_customer_directory(
              ${query.now.toISOString()}::timestamptz, ${londonMonthStart(query.now).toISOString()}::timestamptz,
              ${query.segment}, ${query.sort}, ${text?.term ?? null}, ${text?.memberId ?? null},
              ${only === null ? null : sql.param(only)}::uuid[],
              ${query.after?.num ?? null}::bigint, ${query.after?.id ?? null}::uuid, ${limit})`,
      );
      const list = [...rows].map(toRow);
      const last = list.at(-1);
      return { rows: list, next: list.length === limit && last ? last.cursor : null };
    },
    tx,
  );
}

/** One member of the scoped shop by membership id (any state: left and erased members too), or null. */
export async function readCustomer(
  scope: ShopReadScope,
  membershipId: string,
  now: Date,
  tx?: Transaction,
): Promise<CustomerProfileRow | null> {
  return withScope(
    scope,
    async (q) => {
      const [row] = await q.execute<DirectoryRecord>(
        sql`SELECT * FROM public.shop_customer_directory(
              ${now.toISOString()}::timestamptz, ${londonMonthStart(now).toISOString()}::timestamptz,
              'all', 'recent', NULL, NULL, ${sql.param([membershipId])}::uuid[], NULL, NULL, 1)`,
      );
      if (!row) return null;
      const [amounts] = await q.execute<{ any: boolean }>(
        sql`SELECT EXISTS (SELECT 1 FROM point_requests r
                            WHERE r.shop_id = ${scope.shopId} AND r.membership_id = ${row.membership_id}::uuid
                              AND r.status = 'approved' AND r.amount_pence IS NOT NULL) AS any`,
      );
      return {
        ...toRow(row),
        memberUserId: row.member_user_id,
        hasAmounts: amounts?.any === true,
      };
    },
    tx,
  );
}

export type SegmentCounts = Record<CustomerSegment, number> & {
  /**
   * When the Top 10% set was ranked: the nightly snapshot's time (migration 0041), or `now` when the snapshot is
   * missing or over 26 hours old and the set was ranked live.
   */
  topAsOf: Date;
};

/** The tab counts: every segment of the scoped shop, by the directory's own rules. */
export async function readSegmentCounts(scope: ShopReadScope, now: Date): Promise<SegmentCounts> {
  const [row] = await withScope(scope, (q) =>
    q.execute<{
      all_members: string;
      lapsed: string;
      close_to_reward: string;
      top_spenders: string;
      new_this_month: string;
      top_as_of: string | Date;
    }>(
      sql`SELECT * FROM public.shop_customer_segment_counts(
            ${now.toISOString()}::timestamptz, ${londonMonthStart(now).toISOString()}::timestamptz)`,
    ),
  );
  return {
    all: Number(row?.all_members ?? 0),
    lapsed: Number(row?.lapsed ?? 0),
    close: Number(row?.close_to_reward ?? 0),
    top: Number(row?.top_spenders ?? 0),
    new: Number(row?.new_this_month ?? 0),
    topAsOf: row ? new Date(row.top_as_of) : now,
  };
}

/**
 * Whether the caller may reveal phone numbers in the scoped shop right now (own live staff row: an active owner, or
 * active staff with `can_reveal_phone`). A pre-check only, so a refused reveal never spends the shop's budget; the
 * `reveal_member_phone` definer still decides (42501).
 */
export async function canRevealPhones(scope: ShopScope): Promise<boolean> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ role: shopStaff.role, active: shopStaff.active, can: shopStaff.canRevealPhone })
      .from(shopStaff)
      .where(inShop(shopStaff.shopId, scope, eq(shopStaff.userId, scope.userId)))
      .limit(1),
  );
  return row !== undefined && row.active && (row.role === "owner" || row.can);
}

/** A member's sealed phone number, after the database logged the reveal (same transaction). Null = not found. */
export type SealedPhone = {
  memberUserId: string;
  phoneEnc: string | null;
  phoneKeyId: string | null;
};

/**
 * `reveal_member_phone` (0040): owners, or staff with `can_reveal_phone`; an active member of the scoped shop.
 * Throws 42501 without the permission. Must run inside the caller's transaction so the log row and the reveal
 * commit together.
 */
export async function revealPhoneSealed(
  scope: ShopScope,
  revealId: string,
  membershipId: string,
  tx: Transaction,
): Promise<SealedPhone | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q.execute<{ member_user_id: string; phone_enc: string | null; phone_key_id: string | null }>(
        sql`SELECT * FROM public.reveal_member_phone(${revealId}::uuid, ${membershipId}::uuid)`,
      ),
    tx,
  );
  return row
    ? { memberUserId: row.member_user_id, phoneEnc: row.phone_enc, phoneKeyId: row.phone_key_id }
    : null;
}

/** The team's note on a member (one per member, RLS: the scoped shop's active team), or null. */
export async function readMemberNote(
  scope: ShopReadScope,
  memberUserId: string,
  tx?: Transaction,
): Promise<{ body: string; updatedBy: string; updatedAt: Date } | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          body: memberNotes.body,
          updatedBy: memberNotes.updatedBy,
          updatedAt: memberNotes.updatedAt,
        })
        .from(memberNotes)
        .where(
          and(eq(memberNotes.shopId, scope.shopId), eq(memberNotes.memberUserId, memberUserId)),
        ),
    tx,
  );
  return row ?? null;
}

/** Writes the note (an empty body removes it). The composite key refuses a member of another shop. */
export async function writeMemberNote(
  scope: ShopScope,
  memberUserId: string,
  body: string,
  tx?: Transaction,
): Promise<void> {
  await withScope(
    scope,
    async (q) => {
      if (body === "") {
        await q
          .delete(memberNotes)
          .where(
            and(eq(memberNotes.shopId, scope.shopId), eq(memberNotes.memberUserId, memberUserId)),
          );
        return;
      }
      await q
        .insert(memberNotes)
        .values({ shopId: scope.shopId, memberUserId, body, updatedBy: scope.userId })
        .onConflictDoUpdate({
          target: [memberNotes.shopId, memberNotes.memberUserId],
          set: { body, updatedBy: scope.userId },
        });
    },
    tx,
  );
}

/** One line of a member's purchase history: an approved request (amount, items, gold). */
export type PurchaseLine = {
  requestId: string;
  approvedAt: Date;
  amountPence: number | null;
  items: string[];
  gold: number;
};

/** The member's approved requests in the scoped shop, newest first (keyset on decided_at, id). */
export async function readPurchaseHistory(
  scope: ShopReadScope,
  membershipId: string,
  before: { at: Date; id: string } | null,
  limit: number,
): Promise<PurchaseLine[]> {
  const n = Math.min(Math.max(1, Math.trunc(limit)), CUSTOMER_PAGE_MAX);
  const rows = await withScope(scope, (q) =>
    q.execute<{
      id: string;
      decided_at: string | Date;
      amount_pence: number | null;
      items: string[] | null;
      award_gold: number | null;
    }>(
      sql`SELECT r.id, r.decided_at, r.amount_pence, r.items, r.award_gold
            FROM point_requests r
           WHERE r.shop_id = ${scope.shopId} AND r.membership_id = ${membershipId}::uuid
             AND r.status = 'approved'
             ${before ? sql`AND (r.decided_at, r.id) < (${before.at.toISOString()}::timestamptz, ${before.id}::uuid)` : sql``}
           ORDER BY r.decided_at DESC, r.id DESC
           LIMIT ${n}`,
    ),
  );
  return [...rows].map((r) => ({
    requestId: r.id,
    approvedAt: toDate(r.decided_at),
    amountPence: r.amount_pence,
    items: r.items ?? [],
    gold: r.award_gold ?? 0,
  }));
}
