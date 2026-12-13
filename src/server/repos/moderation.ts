import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import type {
  DecisionAction,
  ModerationAction,
  ModerationItemKind,
  ReportKind,
  ReportReason,
} from "@/lib/moderation/policy";
import type { AdminScope, CustomerScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  listingPhotos,
  listings,
  marketplaceSuspensions,
  moderationActions,
  moderationAppeals,
  moderationItems,
  moderationReports,
  notifications,
  offers,
} from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * P4-04 step D (plan §4–§6): the moderation definers (migration 0129, owner moz_moderation) and the reads around
 * them. The web role writes no moderation table itself: a report, a decision, an appeal and its decision are one
 * definer call each, in the caller's transaction; admin Owner and Moderator read through RLS (0129
 * `*_admin_read`, `listings_moderation_read`, `listing_photos_moderation_read`). The notice job reads as the system.
 */

// ── reports (customer, or a shop team for its feedback) ────────────────────────────────────────────────────────

export type ReportOutcome = "ok" | "repeat" | "own" | "not_found" | "gone" | "ended";

export async function callReport(
  scope: CustomerScope | ShopScope,
  tx: Transaction,
  a: {
    kind: ReportKind;
    targetId: string;
    reason: ReportReason;
    details: string | null;
    reportId: string;
    itemId: string;
  },
): Promise<{ outcome: ReportOutcome; reportId: string | null }> {
  const row = await withScope(
    scope,
    async (q) => {
      // P4-10 (P4-A close security S4): an offer the reporter can't see under their own RLS (a draft, someone
      // else's private offer, an ended one they never claimed, a removed one) answers `not_found` before the definer
      // runs, so its status never leaks. The visibility rule stays the offers policies' alone (DECISIONS 13 Dec).
      if (a.kind === "offer" && scope.kind === "customer") {
        const seen = await q
          .select({ id: offers.id })
          .from(offers)
          .where(eq(offers.id, a.targetId))
          .limit(1);
        if (seen.length === 0) return { outcome: "not_found" as const, report_id: null };
      }
      const [r] = await q.execute<{ outcome: ReportOutcome; report_id: string | null }>(
        sql`SELECT outcome, report_id FROM public.moderation_report(${a.kind}, ${a.targetId}::uuid, ${a.reason},
              ${a.details}, ${a.reportId}::uuid, ${a.itemId}::uuid)`,
      );
      return r;
    },
    tx,
  );
  if (!row) throw new Error("moderation_report: no row");
  return { outcome: row.outcome, reportId: row.report_id };
}

/**
 * D7: the reporter's acknowledgement in their own inbox, in the report's transaction (RLS
 * `notifications_report_received`: type `report_received`, to oneself; a team member's row names their shop). No
 * push and no realtime hint: the sheet shows the same words at once.
 */
export async function insertReportReceived(
  scope: CustomerScope | ShopScope,
  tx: Transaction,
  row: { id: string; payload: Record<string, unknown>; createdAt: Date },
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q.insert(notifications).values({
        id: row.id,
        userId: scope.userId,
        shopId: scope.kind === "shop" ? scope.shopId : null,
        type: "report_received",
        category: "transactional",
        payload: row.payload,
        createdAt: row.createdAt,
      }),
    tx,
  );
}

// ── appeals (the seller) ─────────────────────────────────────────────────────────────────────────────────────────

export type AppealOutcome = "ok" | "repeat" | "not_found" | "expired";

export async function callAppeal(
  scope: CustomerScope,
  tx: Transaction,
  a: { actionId: string; text: string; appealId: string },
): Promise<AppealOutcome> {
  const [row] = await withScope(
    scope,
    (q) =>
      q.execute<{ outcome: AppealOutcome }>(
        sql`SELECT public.moderation_appeal(${a.actionId}::uuid, ${a.text}, ${a.appealId}::uuid) AS outcome`,
      ),
    tx,
  );
  if (!row) throw new Error("moderation_appeal: no row");
  return row.outcome;
}

// ── decisions (admin Owner or Moderator) ─────────────────────────────────────────────────────────────────────────

export type DecideOutcome =
  "ok" | "not_found" | "already_decided" | "changed" | "conflict" | "invalid" | "held";

export async function callDecide(
  scope: AdminScope,
  tx: Transaction,
  a: {
    itemId: string;
    action: DecisionAction;
    reason: string | null;
    expectedVersion: number;
    actionId: string;
  },
): Promise<{ outcome: DecideOutcome; subjectUserId: string | null; suspended: boolean }> {
  // admin-scope: a moderator's audited decision through the definer, in the action's own transaction.
  const [row] = await withScope(
    scope,
    (q) =>
      q.execute<{ outcome: DecideOutcome; subject_user_id: string | null; suspended: boolean }>(
        sql`SELECT outcome, subject_user_id, suspended FROM public.moderation_decide(${a.itemId}::uuid,
              ${a.action}, ${a.reason}, ${a.expectedVersion}::int, ${a.actionId}::uuid)`,
      ),
    tx,
  );
  if (!row) throw new Error("moderation_decide: no row");
  return { outcome: row.outcome, subjectUserId: row.subject_user_id, suspended: row.suspended };
}

export type ItemFacts = {
  kind: ModerationItemKind;
  targetId: string;
  subjectUserId: string | null;
  shopId: string | null;
};

/** An item's kind and target (RLS `moderation_items_admin_read`), for the decision's side effects. */
export async function readItemFacts(
  scope: AdminScope,
  tx: Transaction,
  itemId: string,
): Promise<ItemFacts | null> {
  // admin-scope: part of an audited decision on a global moderation record (no shop's data).
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          kind: moderationItems.kind,
          targetId: moderationItems.targetId,
          subjectUserId: moderationItems.subjectUserId,
          shopId: moderationItems.shopId,
        })
        .from(moderationItems)
        .where(eq(moderationItems.id, itemId))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/**
 * The photos whose public copy a decision can change: one listing's (approve, remove, a restore) or every open
 * listing's of a seller (a suspension or its lifting). RLS `listings_moderation_read` / `listing_photos_moderation_read`.
 */
export async function readPhotoIds(
  scope: AdminScope,
  tx: Transaction,
  by: { listingId: string } | { sellerId: string },
): Promise<string[]> {
  // admin-scope: part of an audited decision; photo ids only, for the public-copy job.
  const rows = await withScope(
    scope,
    (q) =>
      "listingId" in by
        ? q
            .select({ id: listingPhotos.uploadId })
            .from(listingPhotos)
            .where(eq(listingPhotos.listingId, by.listingId))
        : q
            .select({ id: listingPhotos.uploadId })
            .from(listingPhotos)
            .innerJoin(listings, eq(listings.id, listingPhotos.listingId))
            .where(
              and(
                eq(listings.sellerId, by.sellerId),
                inArray(listings.status, ["active", "pending_review"]),
              ),
            ),
    tx,
  );
  return rows.map((r) => r.id);
}

export type AppealDecideOutcome = "ok" | "not_found" | "already_decided" | "conflict";

export async function callAppealDecide(
  scope: AdminScope,
  tx: Transaction,
  a: { appealId: string; grant: boolean; reason: string | null; actionId: string },
): Promise<{
  outcome: AppealDecideOutcome;
  sellerId: string | null;
  lifted: boolean;
  restored: boolean;
}> {
  // admin-scope: a moderator's audited appeal decision through the definer, in the action's own transaction.
  const [row] = await withScope(
    scope,
    (q) =>
      q.execute<{
        outcome: AppealDecideOutcome;
        seller_id: string | null;
        lifted: boolean;
        restored: boolean;
      }>(
        sql`SELECT outcome, seller_id, lifted, restored FROM public.moderation_appeal_decide(${a.appealId}::uuid,
              ${a.grant}, ${a.reason}, ${a.actionId}::uuid)`,
      ),
    tx,
  );
  if (!row) throw new Error("moderation_appeal_decide: no row");
  return {
    outcome: row.outcome,
    sellerId: row.seller_id,
    lifted: row.lifted,
    restored: row.restored,
  };
}

/** The appealed action's item (RLS admin reads), for an appeal decision's side effects. */
export async function readAppealFacts(
  scope: AdminScope,
  tx: Transaction,
  appealId: string,
): Promise<(ItemFacts & { itemId: string; appealedAction: ModerationAction }) | null> {
  // admin-scope: part of an audited appeal decision on global moderation records.
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          itemId: moderationItems.id,
          kind: moderationItems.kind,
          targetId: moderationItems.targetId,
          subjectUserId: moderationItems.subjectUserId,
          shopId: moderationItems.shopId,
          appealedAction: moderationActions.action,
        })
        .from(moderationAppeals)
        .innerJoin(moderationActions, eq(moderationActions.id, moderationAppeals.actionId))
        .innerJoin(moderationItems, eq(moderationItems.id, moderationActions.itemId))
        .where(eq(moderationAppeals.id, appealId))
        .limit(1),
    tx,
  );
  return row ?? null;
}

// ── removal on sight (D11) ───────────────────────────────────────────────────────────────────────────────────────

export type OnSightOutcome = "ok" | "open" | "not_found" | "gone";

export async function callOpenOnSight(
  scope: AdminScope,
  tx: Transaction,
  a: {
    kind: "listing" | "seller";
    listingId: string | null;
    sellerCode: string | null;
    itemId: string;
  },
): Promise<{ outcome: OnSightOutcome; itemId: string | null }> {
  // admin-scope: a moderator opens a global queue item through the definer; audited by the service.
  const [row] = await withScope(
    scope,
    (q) =>
      q.execute<{ outcome: OnSightOutcome; item_id: string | null }>(
        sql`SELECT outcome, item_id FROM public.moderation_open_on_sight(${a.kind}, ${a.listingId}::uuid,
              ${a.sellerCode}, ${a.itemId}::uuid)`,
      ),
    tx,
  );
  if (!row) throw new Error("moderation_open_on_sight: no row");
  return { outcome: row.outcome, itemId: row.item_id };
}

// ── the notice job (system) ──────────────────────────────────────────────────────────────────────────────────────

export type NoticeFacts = {
  action: ModerationAction;
  actorId: string | null;
  createdAt: Date;
  itemId: string;
  itemKind: ModerationItemKind;
  subjectUserId: string | null;
  /** This action holds the seller's suspension (a suspend, or the 3rd strike's automatic one). */
  suspends: boolean;
  /** Reports on the item that still name their reporter (an erased reporter gets nothing). */
  reporters: { reportId: string; userId: string; shopId: string | null }[];
};

/** What a decision's notices need, read as the system (the job checks the producer against `actorId`). */
export async function readNoticeFacts(
  scope: SystemScope,
  actionId: string,
): Promise<NoticeFacts | null> {
  return withScope(scope, async (q) => {
    const [a] = await q
      .select({
        action: moderationActions.action,
        actorId: moderationActions.actorId,
        createdAt: moderationActions.createdAt,
        itemId: moderationItems.id,
        itemKind: moderationItems.kind,
        subjectUserId: moderationItems.subjectUserId,
      })
      .from(moderationActions)
      .innerJoin(moderationItems, eq(moderationItems.id, moderationActions.itemId))
      .where(eq(moderationActions.id, actionId))
      .limit(1);
    if (!a) return null;
    const [held] = await q
      .select({ userId: marketplaceSuspensions.userId })
      .from(marketplaceSuspensions)
      .where(eq(marketplaceSuspensions.actionId, actionId))
      .limit(1);
    const reports = await q
      .select({
        reportId: moderationReports.id,
        userId: moderationReports.reporterId,
        shopId: moderationReports.reporterShopId,
      })
      .from(moderationReports)
      .where(eq(moderationReports.itemId, a.itemId));
    return {
      ...a,
      suspends: held !== undefined,
      reporters: reports.flatMap((r) =>
        r.userId ? [{ reportId: r.reportId, userId: r.userId, shopId: r.shopId }] : [],
      ),
    };
  });
}

export type AppealNoticeFacts = {
  appealId: string;
  appealedActionId: string;
  sellerId: string | null;
  status: "open" | "granted" | "denied";
  decidedAt: Date | null;
  itemId: string;
};

export async function readAppealNoticeFacts(
  scope: SystemScope,
  appealId: string,
): Promise<AppealNoticeFacts | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        appealId: moderationAppeals.id,
        appealedActionId: moderationAppeals.actionId,
        sellerId: moderationAppeals.sellerId,
        status: moderationAppeals.status,
        decidedAt: moderationAppeals.decidedAt,
        itemId: moderationActions.itemId,
      })
      .from(moderationAppeals)
      .innerJoin(moderationActions, eq(moderationActions.id, moderationAppeals.actionId))
      .where(eq(moderationAppeals.id, appealId))
      .limit(1),
  );
  return row ?? null;
}

/**
 * P4-10 (FOLLOWUPS L336): the listing a `remove` action took down is still removed and hasn't expired: after a
 * granted appeal that didn't restore it, the 3-live-listings limit held it. False for any other action or item.
 */
export async function appealedListingStillDown(
  scope: SystemScope,
  appealedActionId: string,
): Promise<boolean> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: listings.id })
      .from(moderationActions)
      .innerJoin(moderationItems, eq(moderationItems.id, moderationActions.itemId))
      .innerJoin(listings, eq(listings.id, moderationItems.targetId))
      .where(
        and(
          eq(moderationActions.id, appealedActionId),
          eq(moderationActions.action, "remove"),
          eq(moderationItems.kind, "listing"),
          eq(listings.status, "removed"),
          sql`${listings.expiresAt} > now()`,
        ),
      )
      .limit(1),
  );
  return rows.length > 0;
}

// ── the seller's own side (step E: My listings, the appeal page, the suspension notice) ─────────────────────────────

export type OwnActionRow = {
  actionId: string;
  itemKind: "listing" | "seller";
  targetId: string;
  action: "remove" | "warn" | "suspend";
  reason: string | null;
  createdAt: Date;
  appealStatus: "open" | "granted" | "denied" | null;
  appealUntil: Date;
  /** A refused appeal's reason (0130, QA Q1); null otherwise. */
  appealReason: string | null;
};

/** The actions taken against the caller (`moderation_own_actions`, 0130): never the moderator or the reporter. */
export async function readOwnActions(scope: CustomerScope): Promise<OwnActionRow[]> {
  const rows = await withScope(scope, (q) =>
    q.execute<{
      action_id: string;
      item_kind: "listing" | "seller";
      target_id: string;
      action: "remove" | "warn" | "suspend";
      reason: string | null;
      created_at: Date | string;
      appeal_status: "open" | "granted" | "denied" | null;
      appeal_until: Date | string;
      appeal_reason: string | null;
    }>(sql`SELECT * FROM public.moderation_own_actions()`),
  );
  return rows.map((r) => ({
    actionId: r.action_id,
    itemKind: r.item_kind,
    targetId: r.target_id,
    action: r.action,
    reason: r.reason,
    createdAt: new Date(r.created_at),
    appealStatus: r.appeal_status,
    appealUntil: new Date(r.appeal_until),
    appealReason: r.appeal_reason,
  }));
}

/** The caller's marketplace suspension, if any (RLS `marketplace_suspensions_own_read`). */
export async function readOwnSuspension(
  scope: CustomerScope,
): Promise<{ actionId: string; automatic: boolean; suspendedAt: Date } | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        actionId: marketplaceSuspensions.actionId,
        automatic: marketplaceSuspensions.automatic,
        suspendedAt: marketplaceSuspensions.suspendedAt,
      })
      .from(marketplaceSuspensions)
      .where(eq(marketplaceSuspensions.userId, scope.userId))
      .limit(1),
  );
  return row ?? null;
}
