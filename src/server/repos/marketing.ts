import "server-only";
import { type SQL, sql } from "drizzle-orm";
import type { MarketingCategory } from "@/lib/notification-preferences";
import type { OfferSegment } from "@/lib/offers/rules";
import { londonMonthStart } from "@/lib/time";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import type { TeamPushSetting } from "@/server/notifications/types";
import { withScope } from "./_base";

/**
 * Marketing recipients (P3-06; COMPLIANCE §3, plan `docs/phases/P3-06-plan.md` §5). Jobs only (moz_worker): the
 * consent rule is part of each INSERT … SELECT, so nobody is picked first and checked later.
 */

/**
 * The consent predicate (P3-07 MUST 9; the SQL twin of `mayNotify` in src/lib/notification-consent.ts, which the
 * integration matrix test holds it to): `m` is a current member who accepts marketing from the shop and hasn't muted
 * it, on an account that isn't erased or blocked (P3-14, P3-D close security L6), whose global `category` is on (no preferences row = on; null = no category check, e.g. the P3-10 suggestion
 * jobs' pick of whom to draft for) and, if `adultsOnly`, has confirmed 18+. The shop's plan (C-140) is the shop-level
 * half, `marketingAllowed`, checked by every marketing sender before this runs.
 */
export const memberAcceptsMarketing = (
  adultsOnly: boolean,
  category: MarketingCategory | null = null,
): SQL => sql`
  m.left_at IS NULL AND m.marketing_opt_in AND NOT m.muted
  AND NOT EXISTS (SELECT 1 FROM customer_profiles e WHERE e.user_id = m.user_id AND e.erased_at IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM users b WHERE b.id = m.user_id AND b.blocked_at IS NOT NULL)
  ${
    adultsOnly
      ? sql`AND EXISTS (SELECT 1 FROM customer_profiles a WHERE a.user_id = m.user_id AND a.is_adult_confirmed)`
      : sql``
  }
  ${
    category === null
      ? sql``
      : sql`AND coalesce((SELECT CASE ${category}::text WHEN 'offers' THEN np.offers WHEN 'rewards' THEN np.rewards
                                  ELSE np.reminders END
                            FROM notification_preferences np WHERE np.user_id = m.user_id), true)`
  }`;

/**
 * Transactional push, the other half of MUST 9 (C-126): of `userIds`, those this notice may reach by push. A customer
 * notice skips a member who muted the shop (inbox only); a shop-team notice goes only while the shop's Settings switch
 * is on; an erased account gets nothing. The notice's inbox row is written whatever this says.
 */
export async function transactionalPushRecipients(
  scope: SystemScope,
  tx: Transaction,
  input: { userIds: readonly string[]; shopId: string | null; teamPush: TeamPushSetting | null },
): Promise<string[]> {
  if (input.userIds.length === 0) return [];
  const setting =
    input.teamPush === null
      ? sql`true`
      : sql`EXISTS (SELECT 1 FROM shops s WHERE s.id = ${input.shopId}::uuid AND CASE ${input.teamPush}::text
              WHEN 'notify_requests' THEN s.notify_requests WHEN 'notify_owner_approvals' THEN s.notify_owner_approvals
              ELSE s.notify_feedback END)`;
  const mute =
    input.teamPush !== null || input.shopId === null
      ? sql`true`
      : sql`NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.shop_id = ${input.shopId}::uuid
                          AND m.muted)`;
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ id: string }>(sql`
        SELECT u.id FROM unnest(${sql.param([...new Set(input.userIds)])}::uuid[]) AS u(id)
         WHERE NOT EXISTS (SELECT 1 FROM customer_profiles e WHERE e.user_id = u.id AND e.erased_at IS NOT NULL)
           AND ${setting} AND ${mute}
         ORDER BY u.id`),
    tx,
  );
  return [...rows].map((r) => r.id);
}

export type MarketingRow = {
  /** Set by the caller (ms precision): the push job names the rows by it (the partition key). */
  createdAt: Date;
  shopId: string;
  type: string;
  /** The type's global category (class table): off → no inbox row and no push (MUST 9). */
  category: MarketingCategory;
  payload: Record<string, unknown>;
  adultsOnly: boolean;
};

/** Writes the notice for each of these users who consents; returns who got it. */
export async function insertMarketingNotifications(
  scope: SystemScope,
  tx: Transaction,
  recipients: readonly { id: string; userId: string }[],
  row: MarketingRow,
): Promise<{ id: string; userId: string }[]> {
  const rows = await withScope(
    scope,
    (q) => q.execute<{ id: string; user_id: string }>(marketingNoticesSql(recipients, row)),
    tx,
  );
  return [...rows].map((r) => ({ id: r.id, userId: r.user_id }));
}

/** The notices' statement (exported, like `privateRecipientsSql`, so the E2E test API runs the job's own SQL). */
export function marketingNoticesSql(
  recipients: readonly { id: string; userId: string }[],
  row: MarketingRow,
): SQL {
  return sql`
        INSERT INTO notifications (id, user_id, shop_id, type, category, payload, created_at)
        SELECT r.id, m.user_id, m.shop_id, ${row.type}, 'marketing', ${JSON.stringify(row.payload)}::jsonb,
               ${row.createdAt.toISOString()}::timestamptz
          FROM unnest(${sql.param(recipients.map((r) => r.id))}::uuid[],
                      ${sql.param(recipients.map((r) => r.userId))}::uuid[]) AS r(id, user_id)
          JOIN memberships m ON m.user_id = r.user_id AND m.shop_id = ${row.shopId}::uuid
         WHERE ${memberAcceptsMarketing(row.adultsOnly, row.category)}
        RETURNING id, user_id`;
}

/** The Customers page's segment rules (0040/0041, 0067) for the shop's member `m`. */
export function inSegment(segment: OfferSegment, shopId: string, now: Date): SQL {
  const at = sql`${now.toISOString()}::timestamptz`;
  switch (segment) {
    case "lapsed":
      return sql`coalesce(m.last_visit_at, m.joined_at) <= ${at} - interval '720 hours'`;
    case "new":
      return sql`m.joined_at >= ${londonMonthStart(now).toISOString()}::timestamptz`;
    case "close":
      return sql`m.progress_gold * 4 >= 3 * (
        SELECT s.sizes[width_bucket(coalesce(m.ingot_started_at, m.joined_at), s.breaks) + 1]
          FROM public.shop_ingot_steps(${shopId}::uuid) s)`;
    case "top":
      return sql`m.id = ANY (ARRAY(
        SELECT unnest(t.ids) FROM public.shop_top_set(${shopId}::uuid, ${at}) t))`;
  }
}

/** Private offers one member may receive from one shop in 7 days (as the announcement cap). */
export const PRIVATE_OFFER_CAP = 2;

export type PrivateOfferDelivery = {
  offerId: string;
  shopId: string;
  ageRestricted: boolean;
  /**
   * P3-07: where the offer came from. A P3-10 suggestion's birthday or win-back offer is "rewards" (its own notice
   * type), any other private offer "offers" (DECISIONS 4 Dec "P3 brief review" (5)).
   */
  origin: "birthday" | "winback" | null;
  target: { membershipId: string } | { segment: OfferSegment };
};

/** The global category a private offer's recipients must have on (its notice type's, class table). */
export const privateOfferCategory = (origin: PrivateOfferDelivery["origin"]): MarketingCategory =>
  origin === null ? "offers" : "rewards";

/** One send at a time per shop, so parallel sends can't pass the cap together. */
export async function lockPrivateOffers(
  scope: SystemScope,
  tx: Transaction,
  shopId: string,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`private_offers:${shopId}`}, 0))`,
      ),
    tx,
  );
}

/**
 * The next page (by membership id) of consenting members in the target: each under the cap gets the offer once.
 * A recipient who left feedback here in the last 14 days is flagged for moderation (COMPLIANCE §1).
 * `last` is the page's last membership (null when the page wasn't full).
 */
export async function insertPrivateRecipients(
  scope: SystemScope,
  tx: Transaction,
  d: PrivateOfferDelivery,
  page: { after: string | null; limit: number; now: Date },
): Promise<{ userIds: string[]; last: string | null }> {
  const rows = await withScope(
    scope,
    (q) => q.execute<{ id: string; user_id: string; sent: boolean }>(privateRecipientsSql(d, page)),
    tx,
  );
  const all = [...rows];
  return {
    userIds: all.filter((r) => r.sent).map((r) => r.user_id),
    last: all.length === page.limit ? (all.at(-1)?.id ?? null) : null,
  };
}

/**
 * The delivery's statement for one page (exported so the E2E test API runs the job's own SQL as `moz_worker`: the web
 * process has no worker pool, P0-20). Rows: each member of the page, and whether they received it.
 */
export function privateRecipientsSql(
  d: PrivateOfferDelivery,
  page: { after: string | null; limit: number; now: Date },
): SQL {
  const at = sql`${page.now.toISOString()}::timestamptz`;
  const target =
    "segment" in d.target
      ? inSegment(d.target.segment, d.shopId, page.now)
      : sql`m.id = ${d.target.membershipId}::uuid`;
  return sql`
        WITH page AS MATERIALIZED (
          SELECT m.id, m.user_id FROM memberships m
           WHERE m.shop_id = ${d.shopId}::uuid
             AND (${page.after}::uuid IS NULL OR m.id > ${page.after}::uuid)
             AND ${memberAcceptsMarketing(d.ageRestricted, privateOfferCategory(d.origin))} AND ${target}
             -- Removed or ended since the job read it: the send stops here (P3-07 review).
             AND EXISTS (SELECT 1 FROM offers o WHERE o.id = ${d.offerId}::uuid AND o.shop_id = ${d.shopId}::uuid
                           AND o.status = 'live' AND o.ends_at > ${at})
           ORDER BY m.id LIMIT ${page.limit}
        ), sent AS (
          INSERT INTO private_offers (offer_id, membership_id, shop_id, created_at)
          SELECT ${d.offerId}::uuid, p.id, ${d.shopId}::uuid, ${at} FROM page p
           WHERE (SELECT count(*) FROM private_offers o
                   WHERE o.membership_id = p.id AND o.created_at > ${at} - interval '7 days') < ${PRIVATE_OFFER_CAP}
          ON CONFLICT DO NOTHING
          RETURNING membership_id
        ), flagged AS (
          INSERT INTO private_offer_flags (offer_id, membership_id, shop_id, created_at)
          SELECT ${d.offerId}::uuid, s.membership_id, ${d.shopId}::uuid, ${at} FROM sent s
           WHERE EXISTS (SELECT 1 FROM feedback f WHERE f.membership_id = s.membership_id
                           AND f.created_at >= ${at} - interval '14 days')
        )
        SELECT p.id, p.user_id, s.membership_id IS NOT NULL AS sent
          FROM page p LEFT JOIN sent s ON s.membership_id = p.id ORDER BY p.id`;
}
