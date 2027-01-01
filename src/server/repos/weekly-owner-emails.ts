import "server-only";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { WEEKLY_EMAIL_STATES, type WeeklyEmailWeek } from "@/lib/weekly-owner-email";
import { REVIEW_SHOP_ID } from "@/server/auth/review-account";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { withScope } from "./_base";

/**
 * The weekly owner email's records (P3-12; migration 0110; rules `src/lib/weekly-owner-email.ts`). Worker-only
 * (system scope): the Monday job picks every owner of every eligible shop, and each send re-reads its row, the shop
 * and the owner before anything goes out. Ids and instants come from the job, never from a request.
 */

const STATES = sql.join(
  [...WEEKLY_EMAIL_STATES].map((s) => sql`${s}::shop_status`),
  sql`, `,
);

/**
 * The name owners see for their shop (trading name, else the legal name), ≤ 120 characters. Shared with the
 * unsubscribe confirm page (`readWeeklyEmailShopName`), so the page names the shop as the mail did (P3-D close L1).
 */
export const ownerShopNameSql = (tradingName: SQLWrapper, name: SQLWrapper): SQL<string> =>
  sql<string>`left(coalesce(nullif(btrim(${tradingName}), ''), nullif(btrim(${name}), ''), 'Your shop'), 120)`;

const SHOP_NAME = ownerShopNameSql(sql`s.trading_name`, sql`s.name`);

/** An owner who can receive the mail: an active owner row on an account that isn't blocked or erased. */
const LIVE_OWNER = sql`ss.role = 'owner' AND ss.active AND u.blocked_at IS NULL AND u.erased_at IS NULL`;

/** Eligible shops by id (not pending, suspended or closed; Settings toggle on, C-131). `last` null on a short page. */
export async function weeklyEmailShopsPage(
  scope: SystemScope,
  page: { after: string | null; limit: number; shopIds?: readonly string[] },
): Promise<{ ids: string[]; last: string | null }> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ id: string }>(sql`
      SELECT s.id FROM shops s
       WHERE s.status IN (${STATES}) AND s.weekly_email AND s.id <> ${REVIEW_SHOP_ID}::uuid
         ${page.after ? sql`AND s.id > ${page.after}::uuid` : sql``}
         ${page.shopIds ? sql`AND s.id = ANY (${sql.param(page.shopIds)}::uuid[])` : sql``}
       ORDER BY s.id
       LIMIT ${page.limit}`),
  );
  const ids = [...rows].map((r) => r.id);
  return { ids, last: ids.length === page.limit ? (ids.at(-1) ?? null) : null };
}

export type WeeklyEmailKey = { shopId: string; userId: string; weekOf: string };

/**
 * Records one mail per live owner of each of `shopIds` (eligibility re-checked in the same statement) for the week,
 * `ON CONFLICT DO NOTHING`: returns only the rows this call inserted, so the caller queues each mail exactly once.
 */
export async function insertWeeklyEmails(
  scope: SystemScope,
  tx: Transaction,
  week: WeeklyEmailWeek,
  shopIds: readonly string[],
): Promise<WeeklyEmailKey[]> {
  if (shopIds.length === 0) return [];
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ shop_id: string; user_id: string }>(sql`
        INSERT INTO weekly_owner_emails (shop_id, user_id, week_of, expires_at)
        SELECT ss.shop_id, ss.user_id, ${week.weekOf}::date, ${week.expiresAt.toISOString()}::timestamptz
          FROM shop_staff ss
          JOIN shops s ON s.id = ss.shop_id
          JOIN users u ON u.id = ss.user_id
         WHERE ss.shop_id = ANY (${sql.param(shopIds)}::uuid[])
           AND s.status IN (${STATES}) AND s.weekly_email
           AND ${LIVE_OWNER}
         ORDER BY ss.shop_id, ss.user_id
        ON CONFLICT DO NOTHING
        RETURNING shop_id, user_id`),
    tx,
  );
  return [...rows].map((r) => ({ shopId: r.shop_id, userId: r.user_id, weekOf: week.weekOf }));
}

export type WeeklyEmailSend = {
  expiresAt: Date;
  sentAt: Date | null;
  shopName: string;
  /** The shop is still eligible now (state and toggle): an owner who opted out since gets nothing. */
  shopEligible: boolean;
  /** The owner's address while they are still a live owner of the shop; null otherwise. */
  ownerEmail: string | null;
};

/** One recorded mail as it stands at send time; null when the row is gone (shop or account removed). */
export async function readWeeklyEmailSend(
  scope: SystemScope,
  key: WeeklyEmailKey,
): Promise<WeeklyEmailSend | null> {
  const rows = await withScope(scope, (q) =>
    q.execute<{
      expires_at: string;
      sent_at: string | null;
      shop_name: string;
      shop_eligible: boolean;
      owner_email: string | null;
    }>(sql`
      SELECT w.expires_at, w.sent_at, ${SHOP_NAME} AS shop_name,
             (s.status IN (${STATES}) AND s.weekly_email) AS shop_eligible,
             (SELECT u.email FROM shop_staff ss JOIN users u ON u.id = ss.user_id
               WHERE ss.shop_id = w.shop_id AND ss.user_id = w.user_id AND ${LIVE_OWNER}) AS owner_email
        FROM weekly_owner_emails w
        JOIN shops s ON s.id = w.shop_id
       WHERE w.shop_id = ${key.shopId}::uuid AND w.user_id = ${key.userId}::uuid
         AND w.week_of = ${key.weekOf}::date`),
  );
  const r = [...rows][0];
  if (!r) return null;
  return {
    expiresAt: new Date(r.expires_at),
    sentAt: r.sent_at === null ? null : new Date(r.sent_at),
    shopName: r.shop_name,
    shopEligible: r.shop_eligible,
    ownerEmail: r.owner_email,
  };
}

/**
 * Whether the mail's addressee is still a live owner of its shop (P3-D close security L1): checked again after the
 * KPIs are read, so an owner demoted to staff while the send runs never gets owner figures.
 */
export async function isWeeklyEmailOwnerLive(
  scope: SystemScope,
  key: Pick<WeeklyEmailKey, "shopId" | "userId">,
): Promise<boolean> {
  const rows = await withScope(scope, (q) =>
    q.execute(sql`
      SELECT 1 FROM shop_staff ss JOIN users u ON u.id = ss.user_id
       WHERE ss.shop_id = ${key.shopId}::uuid AND ss.user_id = ${key.userId}::uuid AND ${LIVE_OWNER}`),
  );
  return [...rows].length === 1;
}

/** How long a send's claim holds before another run may take the mail (P3-D close M1). */
export const WEEKLY_EMAIL_CLAIM_MS = 15 * 60_000;

/**
 * Claims an unsent mail for one send (P3-D close M1): true when this run holds it. A claim younger than 15 minutes
 * (another run is at the provider) or a stamped mail → false. A claim left by a run that died is taken again after
 * 15 minutes.
 */
export async function claimWeeklyEmail(
  scope: SystemScope,
  key: WeeklyEmailKey,
  now: Date,
): Promise<boolean> {
  const stale = new Date(now.getTime() - WEEKLY_EMAIL_CLAIM_MS);
  const rows = await withScope(scope, (q) =>
    q.execute(sql`
      UPDATE weekly_owner_emails SET claimed_at = ${now.toISOString()}::timestamptz
       WHERE shop_id = ${key.shopId}::uuid AND user_id = ${key.userId}::uuid
         AND week_of = ${key.weekOf}::date AND sent_at IS NULL
         AND (claimed_at IS NULL OR claimed_at <= ${stale.toISOString()}::timestamptz)
      RETURNING 1`),
  );
  return [...rows].length === 1;
}

/** Releases this run's claim after a failed send, so the job's retry can send (P3-D close M1). */
export async function releaseWeeklyEmailClaim(
  scope: SystemScope,
  key: WeeklyEmailKey,
  claimedAt: Date,
): Promise<void> {
  await withScope(scope, (q) =>
    q.execute(sql`
      UPDATE weekly_owner_emails SET claimed_at = NULL
       WHERE shop_id = ${key.shopId}::uuid AND user_id = ${key.userId}::uuid
         AND week_of = ${key.weekOf}::date AND sent_at IS NULL
         AND claimed_at = ${claimedAt.toISOString()}::timestamptz`),
  );
}

/** Stamps the mail sent (once: a stamped row is left alone). */
export async function markWeeklyEmailSent(
  scope: SystemScope,
  key: WeeklyEmailKey,
  at: Date,
): Promise<void> {
  await withScope(scope, (q) =>
    q.execute(sql`
      UPDATE weekly_owner_emails SET sent_at = ${at.toISOString()}::timestamptz
       WHERE shop_id = ${key.shopId}::uuid AND user_id = ${key.userId}::uuid
         AND week_of = ${key.weekOf}::date AND sent_at IS NULL`),
  );
}
