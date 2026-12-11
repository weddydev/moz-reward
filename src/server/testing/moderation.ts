import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { reportOutcomeOf } from "@/lib/moderation/notices";
import { REPORT_KINDS } from "@/lib/moderation/policy";
import { mintAdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  marketplaceSuspensions,
  moderationActions,
  moderationAppeals,
  moderationItems,
  moderationReports,
  notifications,
  outbox,
} from "@/server/db/schema";
import { notificationIdFor } from "@/server/notifications/notify";
import { transaction } from "@/server/repos/_base";
import { bumpMarketFeed } from "@/server/services/listing-feed-cache";
import { decideItem, openOnSight } from "@/server/services/moderation";
import { makeAdmin, makeUser } from "./factories";

/**
 * P4-04 step E test hook (`/api/test/moderation-decide`): a fresh admin Moderator opens a listing on sight and decides
 * it through the real service (definer, snapshot, strike, suspension, audit, notices job), so the seller's screens
 * (My listings' removal line, the appeal page, the suspension notice) can be driven before the queue's UI exists.
 */
export async function moderateListing(input: {
  listingId: string;
  action: "remove" | "warn" | "suspend";
  reason: string;
}): Promise<{ actionId: string; suspended: boolean; itemId: string }> {
  const user = await makeUser();
  await makeAdmin(user.id, "moderator");
  const scope = mintAdminScope({ userId: user.id, role: "moderator" });
  const after: (() => unknown)[] = [];
  // admin-scope: a moderator's decision write through the definers (as the admin action runs it), not a cross-shop read.
  const out = await transaction(scope, async (tx) => {
    const { itemId } = await openOnSight(
      scope,
      { kind: "listing", listingId: input.listingId },
      { tx, ip: "local" },
    );
    const decided = await decideItem(
      scope,
      { itemId, action: input.action, reason: input.reason, expectedVersion: 1 },
      { tx, ip: "local", afterCommit: (fn) => after.push(fn), bumpFeed: () => bumpMarketFeed() },
    );
    return { ...decided, itemId };
  });
  for (const fn of after) await fn();
  return out;
}

/**
 * P4-04 step F test hook (`/api/test/moderation-notice-jobs`): what the worker's `notifications:moderation-notice`
 * writes for the decisions on one seller's items (E2E runs no worker, and the web process has no system pool, P0-20):
 * the same rows (types, payloads, deduped ids from `notificationIdFor`, the decision's time) on the owner connection,
 * then each outbox row marked done. Push and realtime hints are left out (E2E pages read on load). The job itself:
 * tests/integration/moderation.test.ts. Returns the notices written.
 */
export async function runModerationNoticeJobs(sellerUserId: string): Promise<number> {
  const rows = await db()
    .select({
      id: outbox.id,
      actionId: sql<string>`${outbox.payload}->'data'->>'actionId'`,
      appealId: sql<string | null>`${outbox.payload}->'data'->'appeal'->>'appealId'`,
      restored: sql<boolean>`coalesce((${outbox.payload}->'data'->'appeal'->>'restored')::boolean, false)`,
      action: moderationActions.action,
      createdAt: moderationActions.createdAt,
      itemId: moderationItems.id,
      kind: moderationItems.kind,
    })
    .from(outbox)
    .innerJoin(
      moderationActions,
      sql`${moderationActions.id}::text = ${outbox.payload}->'data'->>'actionId'`,
    )
    .innerJoin(moderationItems, eq(moderationItems.id, moderationActions.itemId))
    .where(
      and(
        eq(outbox.jobName, "moderation-notice"),
        isNull(outbox.dispatchedAt),
        eq(moderationItems.subjectUserId, sellerUserId),
      ),
    )
    .orderBy(outbox.createdAt);
  const out: (typeof notifications.$inferInsert)[] = [];
  const add = (
    key: string,
    userId: string,
    type: string,
    payload: Record<string, unknown>,
    createdAt: Date,
  ) =>
    out.push({
      id: notificationIdFor(key, userId),
      userId,
      type,
      category: "transactional",
      payload,
      createdAt,
    });
  for (const r of rows) {
    const key = `moderation:${r.actionId}`;
    if (r.appealId) {
      const [appeal] = await db()
        .select({ actionId: moderationAppeals.actionId })
        .from(moderationAppeals)
        .where(eq(moderationAppeals.id, r.appealId));
      add(
        key,
        sellerUserId,
        "appeal_decided",
        {
          appealId: r.appealId,
          actionId: appeal?.actionId,
          granted: r.action === "appeal_grant",
          restored: r.action === "appeal_grant" && r.restored,
        },
        r.createdAt,
      );
    } else {
      if ((REPORT_KINDS as readonly string[]).includes(r.kind)) {
        const reports = await db()
          .select({ id: moderationReports.id, userId: moderationReports.reporterId })
          .from(moderationReports)
          .where(eq(moderationReports.itemId, r.itemId));
        for (const rep of reports)
          if (rep.userId)
            add(
              `${key}:${rep.id}`,
              rep.userId,
              "report_decided",
              { reportId: rep.id, kind: r.kind, outcome: reportOutcomeOf(r.action) },
              r.createdAt,
            );
      }
      if (
        (r.kind === "listing" || r.kind === "seller") &&
        (r.action === "remove" || r.action === "warn" || r.action === "suspend")
      ) {
        const [held] = await db()
          .select({ userId: marketplaceSuspensions.userId })
          .from(marketplaceSuspensions)
          .where(eq(marketplaceSuspensions.actionId, r.actionId));
        add(
          key,
          sellerUserId,
          "moderation_notice",
          { actionId: r.actionId, action: r.action, kind: r.kind, suspended: held !== undefined },
          r.createdAt,
        );
      }
    }
    await db()
      .update(outbox)
      .set({ dispatchedAt: new Date(), completedAt: new Date() })
      .where(eq(outbox.id, r.id));
  }
  if (out.length > 0) await db().insert(notifications).values(out).onConflictDoNothing();
  return out.length;
}
