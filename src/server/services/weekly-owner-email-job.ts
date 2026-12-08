import "server-only";
import { analyticsReport } from "@/lib/dashboard/analytics";
import {
  type WeeklyEmailWeek,
  weeklyEmailDays,
  weeklyEmailDue,
  weeklyEmailStale,
  weeklyEmailWeek,
  weeklyEmailWeekOf,
} from "@/lib/weekly-owner-email";
import { ownerScopeForJob, type ShopScope, type SystemScope } from "@/server/authz/scope";
import { type SendDeps, sendTemplateFromJob } from "@/server/emails/send";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { readAnalytics } from "@/server/repos/analytics";
import { countOpenSuggestions } from "@/server/repos/suggestions";
import {
  claimWeeklyEmail,
  insertWeeklyEmails,
  isWeeklyEmailOwnerLive,
  markWeeklyEmailSent,
  readWeeklyEmailSend,
  releaseWeeklyEmailClaim,
  type WeeklyEmailKey,
  weeklyEmailShopsPage,
} from "@/server/repos/weekly-owner-emails";
import { mintUnsubscribeToken } from "@/server/security/unsubscribe-token";

/**
 * The weekly owner email (P3-12; PRODUCT §10, ARCHITECTURE §10; rules `src/lib/weekly-owner-email.ts`; plan
 * `docs/plans/P3-12.md`).
 *
 * `scheduled:weekly-owner-email` (Mondays 09:00 UK): for the week that just ended, one `email:weekly-owner` job per
 * live owner of each shop that is not pending, suspended or closed and has the Settings toggle on (C-131); a shop
 * with two owners gets two. Each mail's `weekly_owner_emails` row and its outbox row commit together and the row is
 * inserted `ON CONFLICT DO NOTHING`, so a re-run (or a restart later in the week) queues nothing twice.
 *
 * `email:weekly-owner`: re-reads its row, the shop and the owner (an owner who turned the email off, left, or a shop
 * suspended since gets nothing), drops a mail whose next Monday batch is already due, then sends through the P2-11
 * registry and budget: at the pace (150 a UK day) or from 70 % of the combined cap it is deferred to 09:00 UK the
 * next day (JobDeferral), never sent the same day. The KPIs are read only when the mail goes, as that owner (RLS).
 */

/** Shops per transaction. */
const PAGE = 200;

export type WeeklyOwnerEmailRun = { due: boolean; shops: number; queued: number };

/** `shopIds`: only these shops (tests; the schedule runs every eligible shop). */
export type WeeklyOwnerEmailOptions = { shopIds?: readonly string[] };

export async function runWeeklyOwnerEmail(
  scope: SystemScope,
  now: Date = new Date(),
  only: WeeklyOwnerEmailOptions = {},
): Promise<WeeklyOwnerEmailRun> {
  const result: WeeklyOwnerEmailRun = { due: weeklyEmailDue(now), shops: 0, queued: 0 };
  if (!result.due) return result;
  const week = weeklyEmailWeek(now);
  let after: string | null = null;
  do {
    const page = await weeklyEmailShopsPage(scope, {
      after,
      limit: PAGE,
      ...(only.shopIds ? { shopIds: only.shopIds } : {}),
    });
    result.shops += page.ids.length;
    result.queued += await transaction(scope, async (tx) => {
      const keys = await insertWeeklyEmails(scope, tx, week, page.ids);
      for (const key of keys) await writeOutbox(scope, tx, "email", "weekly-owner", key);
      return keys.length;
    });
    after = page.last;
  } while (after);
  return result;
}

export type WeeklyOwnerKpis = {
  visits: number;
  gold: number;
  redeemed: number;
  joins: number;
  repeatPercent: number;
  claims: number;
  suggestionsWaiting: number;
};

/** Last week's KPIs with the Analytics page's definitions (P2-07), plus the suggestions waiting now. */
export async function weeklyOwnerKpis(
  owner: ShopScope,
  week: WeeklyEmailWeek,
): Promise<WeeklyOwnerKpis> {
  const read = await readAnalytics(owner, { from: week.from, to: week.to });
  const { summary } = analyticsReport({ days: weeklyEmailDays(week), ...read });
  const open = await countOpenSuggestions(owner);
  return {
    visits: summary.visits,
    gold: summary.gold,
    redeemed: summary.redeemed,
    joins: summary.joins,
    repeatPercent: summary.repeatPercent,
    claims: summary.claims,
    suggestionsWaiting: open.birthday + open.winback,
  };
}

export type WeeklyOwnerSendResult = "sent" | "skipped" | "dropped";

/** Thrown from the props builder when the addressee stopped being a live owner while the KPIs were read. */
class OwnerGoneDuringSend extends Error {
  constructor() {
    super("weekly owner email: the addressee is no longer a live owner");
    this.name = "OwnerGoneDuringSend";
  }
}

export async function sendWeeklyOwnerEmail(
  scope: SystemScope,
  key: WeeklyEmailKey,
  deps: SendDeps = {},
): Promise<WeeklyOwnerSendResult> {
  const now = deps.now ?? new Date();
  const ctx = { job: "email:weekly-owner", shopId: key.shopId, weekOf: key.weekOf };
  const row = await readWeeklyEmailSend(scope, key);
  if (!row || row.sentAt) {
    log().info({ ...ctx, found: row !== null }, "weekly owner email skipped: gone or already sent");
    return "skipped";
  }
  if (weeklyEmailStale(row.expiresAt, now)) {
    log().info(ctx, "weekly owner email dropped: the next week's batch is due");
    return "dropped";
  }
  if (!row.shopEligible || !row.ownerEmail) {
    log().info(
      { ...ctx, shopEligible: row.shopEligible, owner: row.ownerEmail !== null },
      "weekly owner email skipped: opted out, shop not eligible or no longer an owner",
    );
    return "skipped";
  }
  // P3-D close M1: claim the mail before the provider call, so a stalled-job redelivery while this send is still at
  // the provider skips instead of mailing the owner twice. A failed send (or a budget deferral) releases the claim for
  // the job's retry.
  if (!(await claimWeeklyEmail(scope, key, now))) {
    log().info(ctx, "weekly owner email skipped: another run holds it or it was sent");
    return "skipped";
  }
  const week = weeklyEmailWeekOf(key.weekOf);
  const owner = ownerScopeForJob(scope, { userId: key.userId, shopId: key.shopId });
  const ownerEmail = row.ownerEmail;
  try {
    await sendTemplateFromJob(
      "weekly-owner",
      ownerEmail,
      async () => {
        const kpis = await weeklyOwnerKpis(owner, week);
        // P3-D close security L1: the owner check above ran before the KPI read; check again after it, so someone
        // demoted to staff (or removed, blocked, erased) meanwhile never gets the owner's figures.
        if (!(await isWeeklyEmailOwnerLive(scope, key))) throw new OwnerGoneDuringSend();
        return {
          shopName: row.shopName,
          weekOf: key.weekOf,
          ...kpis,
          // Minted per send (not at fan-out), so a mail deferred to another day still carries a fresh 60-day token.
          unsubscribeToken: mintUnsubscribeToken({ shopId: key.shopId, userId: key.userId }, now),
        };
      },
      { ...deps, now },
    );
  } catch (err) {
    if (err instanceof OwnerGoneDuringSend) {
      await releaseWeeklyEmailClaim(scope, key, now);
      log().info(ctx, "weekly owner email skipped: no longer an owner after the KPI read");
      return "skipped";
    }
    await releaseWeeklyEmailClaim(scope, key, now).catch((releaseErr: unknown) => {
      // The claim then lapses after 15 minutes; the job's retry after that sends.
      log().warn({ ...ctx, err: releaseErr }, "weekly owner email claim not released");
    });
    throw err;
  }
  await markWeeklyEmailSent(scope, key, now);
  return "sent";
}
