import "server-only";
import { type SQL, sql } from "drizzle-orm";
import type { PurgeRuleKey } from "@/lib/retention";
import { LONDON_TZ } from "@/lib/time";
import type { SystemScope } from "@/server/authz/scope";
import { withScope } from "./_base";

/**
 * The retention purge's statements (P2-13 step F; COMPLIANCE §2.6; plan docs/phases/P2-13-plan.md §7). Each call is
 * one batch in its own transaction (a system scope runs each statement on its own), so an interrupted run keeps
 * what it finished and the next run picks up the rest. The conditions are the same as the database's
 * `retention_delete_guard` (drizzle/0076, last replaced in 0082): the worker can't remove a row the schedule still keeps. Every statement
 * is a constant: no caller input reaches a table name or a condition, only the batch size.
 */

/** Today's UK date, for the day- and week-keyed counters (P4-08). */
const UK_TODAY = sql.raw(`(now() AT TIME ZONE '${LONDON_TZ}')::date`);

/** Row rules: one table, one "past its period" condition, the index the scan follows. */
export const PURGE_RULES = {
  /** Magic-link and other verification tokens, 24 h after they expired. */
  verifications: (n: number) => sql`DELETE FROM public.verifications t USING (
      SELECT id FROM public.verifications WHERE expires_at < now() - interval '24 hours'
       ORDER BY expires_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** Sessions, 30 days after they expired (the expiry already carries the role's lifetime). */
  sessions: (n: number) => sql`DELETE FROM public.sessions t USING (
      SELECT id FROM public.sessions WHERE expires_at < now() - interval '30 days'
       ORDER BY expires_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** Rejected, expired and cancelled point requests, 24 months after the decision (approved ones stay). */
  closedRequests: (n: number) => sql`DELETE FROM public.point_requests t USING (
      SELECT id FROM public.point_requests
       WHERE status IN ('rejected', 'expired', 'cancelled') AND decided_at < now() - interval '24 months'
       ORDER BY decided_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** The expiry job's record of the warnings it sent, 24 months after sending. */
  expiryWarnings: (n: number) => sql`DELETE FROM public.points_expiry_warnings t USING (
      SELECT id FROM public.points_expiry_warnings WHERE sent_at < now() - interval '24 months'
       ORDER BY sent_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** C-116: who saw a member's phone number, 12 months after the reveal. */
  revealLogs: (n: number) => sql`DELETE FROM public.phone_reveals t USING (
      SELECT id FROM public.phone_reveals WHERE revealed_at < now() - interval '12 months'
       ORDER BY revealed_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** C-103: fraud flags, 24 months after they were closed (dismissed or confirmed); open flags stay. */
  fraudFlags: (n: number) => sql`DELETE FROM public.fraud_flags t USING (
      SELECT id FROM public.fraud_flags
       WHERE closed_at IS NOT NULL AND status <> 'open' AND closed_at < now() - interval '24 months'
       ORDER BY closed_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** C-134: rejected shop applications (and their notes, by cascade), 12 months after the rejection. */
  rejectedApplications: (n: number) => sql`DELETE FROM public.applications t USING (
      SELECT id FROM public.applications
       WHERE status = 'rejected' AND reviewed_at < now() - interval '12 months'
       ORDER BY reviewed_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** Finished account recoveries, 24 months after their last change (the table's own guard says the same). */
  recoveries: (n: number) => sql`DELETE FROM public.account_recoveries t USING (
      SELECT id FROM public.account_recoveries
       WHERE status IN ('cancelled', 'completed', 'failed') AND updated_at < now() - interval '24 months'
       ORDER BY updated_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** P5-14: a password reset's link record, 30 days after it was asked for (its own guard says the same). */
  resetLinks: (n: number) => sql`DELETE FROM public.password_resets t USING (
      SELECT id FROM public.password_resets WHERE created_at < now() - interval '30 days'
       ORDER BY created_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** Finished data requests (export or erasure), 24 months after they finished, once their file is gone. */
  dataRequests: (n: number) => sql`DELETE FROM public.data_requests t USING (
      SELECT id FROM public.data_requests
       WHERE status <> 'pending' AND coalesce(finished_at, updated_at) < now() - interval '24 months'
         AND (file_key IS NULL OR swept_at IS NOT NULL)
       ORDER BY coalesce(finished_at, updated_at) LIMIT ${n}) d WHERE t.id = d.id`,
  /**
   * C-200: a customer's saved (bookmarked) offers, 30 days after the offer's end: its window's end, or earlier when
   * the shop stopped it or the platform removed it (`least` skips the nulls).
   */
  savedOffers: (n: number) => sql`DELETE FROM public.saved_offers t USING (
      SELECT s.user_id, s.offer_id FROM public.saved_offers s JOIN public.offers o ON o.id = s.offer_id
       WHERE least(o.ends_at, o.ended_at, o.removed_at) < now() - interval '30 days'
       ORDER BY s.offer_id, s.user_id LIMIT ${n}) d WHERE t.user_id = d.user_id AND t.offer_id = d.offer_id`,
  /**
   * C-204: offer claims (a claim's code goes with it by the foreign key), a customer's private offers (their Accept
   * or Skip) and the shop's private offer targets, 24 months after the offer's end (as saved offers: its window's
   * end, or its earlier stop or removal).
   */
  offerClaims: (n: number) => sql`DELETE FROM public.offer_claims t USING (
      SELECT c.id FROM public.offer_claims c JOIN public.offers o ON o.id = c.offer_id
       WHERE least(o.ends_at, o.ended_at, o.removed_at) < now() - interval '24 months'
       ORDER BY c.id LIMIT ${n}) d WHERE t.id = d.id`,
  privateOffers: (n: number) => sql`DELETE FROM public.private_offers t USING (
      SELECT p.offer_id, p.membership_id FROM public.private_offers p JOIN public.offers o ON o.id = p.offer_id
       WHERE least(o.ends_at, o.ended_at, o.removed_at) < now() - interval '24 months'
       ORDER BY p.offer_id, p.membership_id LIMIT ${n}) d
     WHERE t.offer_id = d.offer_id AND t.membership_id = d.membership_id`,
  privateOfferTargets: (n: number) => sql`DELETE FROM public.private_offer_targets t USING (
      SELECT p.offer_id FROM public.private_offer_targets p JOIN public.offers o ON o.id = p.offer_id
       WHERE least(o.ends_at, o.ended_at, o.removed_at) < now() - interval '24 months'
       ORDER BY p.offer_id LIMIT ${n}) d WHERE t.offer_id = d.offer_id`,
  /** Private feedback, 24 months after it was sent, whatever its rating. */
  feedback: (n: number) => sql`DELETE FROM public.feedback t USING (
      SELECT id FROM public.feedback WHERE created_at < now() - interval '24 months'
       ORDER BY created_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** P3-10: a shop's birthday and win-back drafts, 12 months after they were made, whatever was done with them. */
  suggestions: (n: number) => sql`DELETE FROM public.suggestions t USING (
      SELECT id FROM public.suggestions WHERE created_at < now() - interval '12 months'
       ORDER BY created_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** P3-11: referrals, 24 months after the friend's qualifying approval, or after the friend joined when none came. */
  referrals: (n: number) => sql`DELETE FROM public.referrals t USING (
      SELECT id FROM public.referrals WHERE coalesce(decided_at, created_at) < now() - interval '24 months'
       ORDER BY coalesce(decided_at, created_at) LIMIT ${n}) d WHERE t.id = d.id`,
  /**
   * P3-07 (MUST 16): a push subscription unused (no re-bind, no successful push) for 90 days. Its session's own purge
   * (30 days after expiry) and erasure already remove it sooner by the foreign key; deliveries go with it.
   */
  pushSubscriptions: (n: number) => sql`DELETE FROM public.push_subscriptions t USING (
      SELECT id FROM public.push_subscriptions WHERE last_used_at < now() - interval '90 days'
       ORDER BY last_used_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** P3-07: one push's delivery row, 30 days after it was made (push_retention_guard repeats the cutoff). */
  pushDeliveries: (n: number) => sql`DELETE FROM public.push_deliveries t USING (
      SELECT id FROM public.push_deliveries WHERE created_at < now() - interval '30 days'
       ORDER BY created_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** P3-07: the cross-shop cap's count (a rolling 7 days), 30 days after the push. */
  marketingPushLedger: (n: number) => sql`DELETE FROM public.marketing_push_ledger t USING (
      SELECT user_id, notification_id FROM public.marketing_push_ledger WHERE sent_at < now() - interval '30 days'
       ORDER BY sent_at LIMIT ${n}) d WHERE t.user_id = d.user_id AND t.notification_id = d.notification_id`,
  /** P3-12: a customer's monthly recap, 13 months after it was made (monthly_recaps_retention_guard repeats it). */
  monthlyRecaps: (n: number) => sql`DELETE FROM public.monthly_recaps t USING (
      SELECT id FROM public.monthly_recaps WHERE created_at < now() - interval '13 months'
       ORDER BY created_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** P3-12: the weekly owner email's send records (ids and times), 90 days after each was made. */
  weeklyOwnerSends: (n: number) => sql`DELETE FROM public.weekly_owner_emails t USING (
      SELECT shop_id, user_id, week_of FROM public.weekly_owner_emails WHERE created_at < now() - interval '90 days'
       ORDER BY created_at LIMIT ${n}) d
      WHERE t.shop_id = d.shop_id AND t.user_id = d.user_id AND t.week_of = d.week_of`,
  /**
   * P4-07: a Stack the Gold session, 12 months after it started, unless an open fraud flag points to it (design check
   * SHOULD 9: evidence outlives the period while the flag is open): by session id, or the player-day flag of its player
   * and UK day (one flag per day names only the first refusal); game_sessions_retention_guard repeats both.
   */
  gameSessions: (n: number) => sql`DELETE FROM public.game_sessions t USING (
      SELECT s.id FROM public.game_sessions s
       WHERE s.started_at < now() - interval '12 months'
         AND NOT EXISTS (SELECT 1 FROM public.fraud_flags f
                          WHERE f.status = 'open' AND ((f.entity = 'game_session' AND f.entity_id = s.id)
                                                       OR f.details->>'sessionId' = s.id::text
                                                       OR (f.entity = 'game_player_day'
                                                           AND lower(f.details->>'userId') = s.user_id::text
                                                           AND f.details->>'ukDay' = to_char(s.uk_day, 'YYYY-MM-DD'))))
       ORDER BY s.started_at LIMIT ${n}) d WHERE t.id = d.id`,
  /**
   * P4-01: the photos of a listing 30 days past its end (sold, ended or removed: `ended_at`; never ended: its expiry)
   * are released, so no listing can take them again and the job deletes their files after the `listings` rule.
   */
  listingPhotos: (n: number) => sql`UPDATE public.uploads t SET released_at = now() FROM (
      SELECT p.upload_id FROM public.listing_photos p
        JOIN public.listings l ON l.id = p.listing_id
        JOIN public.uploads u ON u.id = p.upload_id
       WHERE coalesce(l.ended_at, l.expires_at) < now() - interval '30 days'
         AND u.status = 'ready' AND u.released_at IS NULL
       ORDER BY coalesce(l.ended_at, l.expires_at), p.upload_id LIMIT ${n}) d
     WHERE t.id = d.upload_id`,
  /**
   * P4-01: a listing (with its sealed contact number; its photo rows and reveals by cascade) 30 days past its end
   * (listings_retention_guard repeats the cutoff).
   */
  listings: (n: number) => sql`DELETE FROM public.listings t USING (
      SELECT id FROM public.listings WHERE coalesce(ended_at, expires_at) < now() - interval '30 days'
       ORDER BY coalesce(ended_at, expires_at) LIMIT ${n}) d WHERE t.id = d.id`,
  /**
   * P4-01 / P4-03: who revealed a listing's number, 12 months after the reveal (its own guard repeats it). C-215: no
   * longer cut short by the listing's purge (no foreign key to the listing).
   */
  listingReveals: (n: number) => sql`DELETE FROM public.listing_reveals t USING (
      SELECT id FROM public.listing_reveals WHERE created_at < now() - interval '12 months'
       ORDER BY created_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** P4-03: an under-18 answer's date, 12 months after it was given (age_refusals_retention_guard repeats it). */
  ageRefusals: (n: number) => sql`DELETE FROM public.age_refusals t USING (
      SELECT user_id FROM public.age_refusals WHERE refused_at < now() - interval '12 months'
       ORDER BY refused_at LIMIT ${n}) d WHERE t.user_id = d.user_id`,
  /**
   * P4-04 (D9): a decided moderation item 2 years after its decision, with its reports, actions, appeals and strikes
   * (by cascade; `moderation_items_retention_guard` repeats the rule). An item whose action still holds a seller's
   * suspension is skipped: the suspension names the action, and the record stays while it is in force. So is one with
   * an open appeal, and the two years run from its latest action or appeal decision (P5-14; stricter than the guard).
   */
  moderationItems: (n: number) => sql`DELETE FROM public.moderation_items t USING (
      SELECT i.id FROM public.moderation_items i
       WHERE i.status = 'decided' AND i.decided_at < now() - interval '2 years'
         AND NOT EXISTS (SELECT 1 FROM public.moderation_actions a
                           JOIN public.marketplace_suspensions s ON s.action_id = a.id
                          WHERE a.item_id = i.id)
         AND NOT EXISTS (SELECT 1 FROM public.moderation_actions a
                          WHERE a.item_id = i.id AND a.created_at >= now() - interval '2 years')
         AND NOT EXISTS (SELECT 1 FROM public.moderation_actions a
                           JOIN public.moderation_appeals p ON p.action_id = a.id
                          WHERE a.item_id = i.id
                            AND (p.status = 'open' OR p.decided_at >= now() - interval '2 years'))
       ORDER BY i.decided_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** P4-04 (C-212c, D9): a removed listing's snapshot 2 years after the removal (its own guard repeats it). */
  moderationSnapshots: (n: number) => sql`DELETE FROM public.moderation_snapshots t USING (
      SELECT listing_id FROM public.moderation_snapshots WHERE removed_at < now() - interval '2 years'
       ORDER BY removed_at LIMIT ${n}) d WHERE t.listing_id = d.listing_id`,
  /** Device signals [18]: a session's IP address and user agent, 90 days after it began (the session may live on). */
  deviceSignals: (
    n: number,
  ) => sql`UPDATE public.sessions t SET ip_address = NULL, user_agent = NULL FROM (
      SELECT id FROM public.sessions
       WHERE (ip_address IS NOT NULL OR user_agent IS NOT NULL) AND created_at < now() - interval '90 days'
       ORDER BY created_at LIMIT ${n}) d WHERE t.id = d.id`,
  /**
   * P4-08 (C-102): hashed device signals, 90 days after last seen (fraud_retention_guard repeats it). Not the sessions
   * rule above (`deviceSignals`), which clears a session's raw IP and user agent.
   */
  deviceSignalRows: (n: number) => sql`DELETE FROM public.device_signals t USING (
      SELECT id FROM public.device_signals WHERE last_seen_at < now() - interval '90 days'
       ORDER BY last_seen_at LIMIT ${n}) d WHERE t.id = d.id`,
  /** P4-08: the award-check job's replay markers, 90 days after the award was counted. */
  fraudAwardEvents: (n: number) => sql`DELETE FROM public.fraud_award_events t USING (
      SELECT receipt_id FROM public.fraud_award_events WHERE processed_at < now() - interval '90 days'
       ORDER BY processed_at LIMIT ${n}) d WHERE t.receipt_id = d.receipt_id`,
  /** P4-08 rule 1: a shop's award day, 35 UK days on (the baseline reads the previous 30 and today). */
  fraudShopAwardDays: (n: number) => sql`DELETE FROM public.fraud_shop_award_days t USING (
      SELECT shop_id, uk_day FROM public.fraud_shop_award_days
       WHERE uk_day < ${UK_TODAY} - 35
       ORDER BY uk_day LIMIT ${n}) d WHERE t.shop_id = d.shop_id AND t.uk_day = d.uk_day`,
  /** P4-08 rule 2: a customer's award day, 7 UK days on (the rule reads today only). */
  fraudCustomerDays: (n: number) => sql`DELETE FROM public.fraud_customer_days t USING (
      SELECT user_id, uk_day FROM public.fraud_customer_days
       WHERE uk_day < ${UK_TODAY} - 7
       ORDER BY uk_day LIMIT ${n}) d WHERE t.user_id = d.user_id AND t.uk_day = d.uk_day`,
  /** P4-08 rule 3: a team member's week with one customer, 6 weeks on (the rule reads the current week only). */
  fraudStaffCustomerWeeks: (
    n: number,
  ) => sql`DELETE FROM public.fraud_staff_customer_weeks t USING (
      SELECT staff_user_id, customer_user_id, shop_id, week_start FROM public.fraud_staff_customer_weeks
       WHERE week_start < ${UK_TODAY} - 42
       ORDER BY week_start LIMIT ${n}) d
     WHERE t.staff_user_id = d.staff_user_id AND t.customer_user_id = d.customer_user_id
       AND t.shop_id = d.shop_id AND t.week_start = d.week_start`,
  /** P4-09: a broadcast's deliveries, 24 months after its banner's last day (broadcasts_retention_guard repeats it). */
  broadcastShops: (n: number) => sql`DELETE FROM public.broadcast_shops t USING (
      SELECT s.broadcast_id, s.shop_id FROM public.broadcast_shops s
        JOIN public.broadcasts b ON b.id = s.broadcast_id
       WHERE b.show_until < now() - interval '24 months'
       ORDER BY b.show_until LIMIT ${n}) d WHERE t.broadcast_id = d.broadcast_id AND t.shop_id = d.shop_id`,
  /** P4-09: a platform broadcast, 24 months after its banner's last day (its deliveries go first, or by cascade). */
  broadcasts: (n: number) => sql`DELETE FROM public.broadcasts t USING (
      SELECT id FROM public.broadcasts WHERE show_until < now() - interval '24 months'
       ORDER BY show_until LIMIT ${n}) d WHERE t.id = d.id`,
  /**
   * P5-01 (C-314, COMPLAINTS_PROCESS §6): a data protection complaint 3 years after it was closed; open and acknowledged
   * ones stay (data_complaints_retention_guard repeats the rule).
   */
  dataComplaints: (n: number) => sql`DELETE FROM public.data_complaints t USING (
      SELECT id FROM public.data_complaints WHERE status = 'closed' AND closed_at < now() - interval '3 years'
       ORDER BY closed_at LIMIT ${n}) d WHERE t.id = d.id`,
} as const satisfies Record<PurgeRuleKey, (n: number) => SQL>;

export type PurgeRule = PurgeRuleKey;

/** One batch of a row rule; returns how many rows it removed (or, for device signals, cleared). */
export async function purgeBatch(
  scope: SystemScope,
  rule: PurgeRule,
  limit: number,
): Promise<number> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10_000)
    throw new Error(`purgeBatch: limit must be 1..10000, got ${String(limit)}`);
  const rows = await withScope(scope, (q) =>
    q.execute<{ n: number }>(
      sql`WITH done AS (${PURGE_RULES[rule](limit)} RETURNING 1) SELECT count(*)::int AS n FROM done`,
    ),
  );
  return [...rows][0]?.n ?? 0;
}

/** C-90: drops up to `max` whole notifications months past 12 months (definer, drizzle/0076); returns how many. */
export async function dropExpiredNotificationPartitions(
  scope: SystemScope,
  max: number,
): Promise<number> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ dropped: number }>(
      sql`SELECT public.drop_expired_notifications_partitions(${max}) AS dropped`,
    ),
  );
  return [...rows][0]?.dropped ?? 0;
}

/**
 * Customer activity that keeps an account active: a ledger entry the customer's own visits, redemptions or bonuses
 * made (expiry, reversal and adjustment entries are the shop's or the system's, not the customer's).
 */
const RECENT_LEDGER = sql`EXISTS (
  SELECT 1 FROM public.memberships m JOIN public.ledger_entries le ON le.membership_id = m.id
   WHERE m.user_id = u.id AND le.created_at >= now() - interval '24 months'
     AND le.type IN ('earn', 'redeem', 'bonus_streak', 'bonus_referral', 'bonus_game'))`;

/**
 * Where the inactive-account scan stopped (P2-C close, code review M4): the last account looked at, as the scan's
 * order `(coalesce(last_sign_in_at, created_at), id)`. The time stays text so it round-trips with its microseconds
 * (a JS Date would cut them and the keyset would see the same account again).
 */
export type ScanCursor = { at: string; id: string } | null;

const INACTIVE_SCAN = "retention:inactive-scan";

export async function readInactiveCursor(scope: SystemScope): Promise<ScanCursor> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ at: string | null; id: string | null }>(sql`
      SELECT after_at::text AS at, after_id::text AS id FROM public.job_cursors WHERE name = ${INACTIVE_SCAN}`),
  );
  const row = [...rows][0];
  return row?.at && row.id ? { at: row.at, id: row.id } : null;
}

export async function saveInactiveCursor(scope: SystemScope, cursor: ScanCursor): Promise<void> {
  await withScope(scope, (q) =>
    q.execute(sql`
      INSERT INTO public.job_cursors (name, after_at, after_id)
      VALUES (${INACTIVE_SCAN}, ${cursor?.at ?? null}::timestamptz, ${cursor?.id ?? null}::uuid)
      ON CONFLICT (name) DO UPDATE SET after_at = EXCLUDED.after_at, after_id = EXCLUDED.after_id,
                                       updated_at = now()`),
  );
}

const SEEN = sql`coalesce(u.last_sign_in_at, u.created_at)`;

/**
 * Flags, for admin review, customer accounts with no sign-in and no ledger activity for 24 months (COMPLIANCE §2.6:
 * reviewed, never deleted automatically). Pages over the stale, unflagged, unerased accounts only (partial index
 * users_inactive_scan_idx, P2-C close M4), in `(seen, id)` order after `after` and up to `until` (inclusive) when
 * given; returns how many were flagged and the last account looked at (null when the range is done).
 */
export async function flagInactiveBatch(
  scope: SystemScope,
  after: ScanCursor,
  limit: number,
  until: ScanCursor = null,
): Promise<{ flagged: number; last: ScanCursor }> {
  const from = after ?? { at: "-infinity", id: "00000000-0000-0000-0000-000000000000" };
  const upTo = until
    ? sql`AND (${SEEN}, u.id) <= (${until.at}::timestamptz, ${until.id}::uuid)`
    : sql``;
  const rows = await withScope(scope, (q) =>
    q.execute<{ last_at: string | null; last_id: string | null; flagged: number }>(sql`
      WITH page AS (
        SELECT u.id, ${SEEN} AS seen FROM public.users u
         WHERE u.inactive_flagged_at IS NULL AND u.erased_at IS NULL
           AND ${SEEN} < now() - interval '24 months'
           AND (${SEEN}, u.id) > (${from.at}::timestamptz, ${from.id}::uuid) ${upTo}
         ORDER BY ${SEEN}, u.id LIMIT ${limit}
      ), due AS (
        SELECT u.id FROM public.users u JOIN page p ON p.id = u.id
         WHERE EXISTS (SELECT 1 FROM public.customer_profiles cp WHERE cp.user_id = u.id)
           AND NOT EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = u.id)
           AND NOT EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.user_id = u.id AND s.active)
           AND NOT ${RECENT_LEDGER}
      ), flagged AS (
        UPDATE public.users t SET inactive_flagged_at = now() FROM due WHERE t.id = due.id RETURNING 1
      ), last AS (
        SELECT seen, id FROM page ORDER BY seen DESC, id DESC LIMIT 1
      )
      SELECT (SELECT seen::text FROM last) AS last_at, (SELECT id::text FROM last) AS last_id,
             (SELECT count(*)::int FROM flagged) AS flagged`),
  );
  const row = [...rows][0];
  const last = row?.last_at && row.last_id ? { at: row.last_at, id: row.last_id } : null;
  return { flagged: row?.flagged ?? 0, last };
}

/**
 * Clears the flag of accounts that are no longer inactive: ledger activity since (a sign-in clears it at once, by
 * the `sessions_mark_sign_in` trigger) or erased (the review is over). Returns how many.
 */
export async function unflagActiveBatch(scope: SystemScope, limit: number): Promise<number> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ n: number }>(sql`
      WITH due AS (
        SELECT u.id FROM public.users u
         WHERE u.inactive_flagged_at IS NOT NULL
           AND (u.erased_at IS NOT NULL OR ${RECENT_LEDGER}
                OR coalesce(u.last_sign_in_at, u.created_at) >= now() - interval '24 months')
         ORDER BY u.id LIMIT ${limit} FOR UPDATE OF u SKIP LOCKED
      ), cleared AS (
        UPDATE public.users t SET inactive_flagged_at = NULL FROM due WHERE t.id = due.id RETURNING 1
      )
      SELECT count(*)::int AS n FROM cleared`),
  );
  return [...rows][0]?.n ?? 0;
}
