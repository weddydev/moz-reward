import "server-only";
import { newId } from "@/lib/id";
import type {
  AppealDecideInput,
  AppealInput,
  DecideInput,
  OnSightRef,
  ReportInput,
} from "@/lib/moderation/input";
import { REPORT_ACKNOWLEDGEMENT } from "@/lib/moderation/notices";
import type { ReportKind } from "@/lib/moderation/policy";
import type { AdminScope, CustomerScope, ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { NOTIFICATION_TYPES } from "@/server/notifications/types";
import { transaction } from "@/server/repos/_base";
import { readSellerByCode } from "@/server/repos/listing-reads";
import {
  callAppeal,
  callAppealDecide,
  callDecide,
  callOpenOnSight,
  callReport,
  insertReportReceived,
  type ItemFacts,
  readAppealFacts,
  readItemFacts,
  readPhotoIds,
} from "@/server/repos/moderation";
import { UNAVAILABLE_RETRY_SEC } from "@/server/security/rate-limit";
import { isTurnstileOutage, verifyTurnstile } from "@/server/security/turnstile";
import { audit } from "./audit";
import { queueListingPhotoSync } from "./listing-photos";
import { takeAppealPlace, takeReportPlace } from "./moderation-limits";
import { OFFER_REMOVERS, removeOffer } from "./offer-claims";

/**
 * Moderation service (P4-04 plan §4–§7, step D; PRODUCT §13, §16; COMPLIANCE §4). Every write is one definer call
 * (migration 0127) in the caller's transaction, plus what the definer leaves to the service there (DECISIONS 11 Dec
 * step C (2)): the reporter's acknowledgement row, the audit row, the `notifications:moderation-notice` job, a
 * removed offer (P3-06's path) and the listing photos' public-copy job. Walls, in order: the action's schema, the
 * role (here again), Turnstile (reports), the day and hour allowances (fail closed, a place given back for anything
 * that didn't happen), then the definer's own checks (scope, target state, one decision, different moderator).
 */

export const MODERATION_MESSAGES = {
  acknowledged: REPORT_ACKNOWLEDGEMENT,
  checkFailed: "Please complete the security check and try again.",
  checkDown: "We couldn't run the security check just now. Please try again in a minute.",
  own: "You can't report your own listing or profile.",
  gone: "This has already been taken down.",
  listingEnded: "This listing has ended.",
  offerEnded: "This offer has ended.",
  notFound: "We couldn't find that. It may have been taken down already.",
  alreadyDecided: "Already decided: another moderator got there first.",
  changed: "This listing was edited since you opened it. Reload to review the new version.",
  reporter: "You reported this, so another moderator needs to decide it.",
  invalid: "That action doesn't apply to this item.",
  appealOwn: "You made this decision, so another moderator needs to decide the appeal.",
  appealRepeat: "You've already appealed this decision.",
  appealExpired: "The 30 days to appeal this decision have passed.",
  onSightGone: "This listing has already been removed.",
} as const;

const MODERATORS: readonly AdminScope["role"][] = ["owner", "moderator"];

function assertModerator(scope: AdminScope): void {
  if (!MODERATORS.includes(scope.role)) throw new AppError("FORBIDDEN");
}

const turnstileRefusal = (): AppError =>
  new AppError("VALIDATION", MODERATION_MESSAGES.checkFailed, {
    turnstileToken: [MODERATION_MESSAGES.checkFailed],
  });

export type ReportDeps = {
  /** `clientIp()` of the request. */
  ip: string;
  now?: Date;
  verify?: typeof verifyTurnstile;
};

/** What the sheet shows: the acknowledgement, for a new report and a repeat alike (§5). */
export type ReportAnswer = { acknowledged: string; repeat: boolean };

/**
 * A report (§5, D6, D7, D10): a customer reports a listing, a seller or an offer; a shop's team reports feedback
 * their shop received. A new report and its `report_received` inbox row are one transaction; a repeat (this reporter
 * already reported the open item) answers the same and gives its place back.
 */
export async function reportContent(
  scope: CustomerScope | ShopScope,
  input: ReportInput,
  deps: ReportDeps,
): Promise<ReportAnswer> {
  const isTeam = scope.kind === "shop";
  if ((input.kind === "feedback") !== isTeam) throw new AppError("FORBIDDEN");
  if (scope.kind === "shop" && input.kind === "feedback" && input.shopId !== scope.shopId)
    throw new AppError("FORBIDDEN");

  const human = await (deps.verify ?? verifyTurnstile)(input.turnstileToken, deps.ip, {
    action: "report",
  });
  if (!human.ok) {
    if (human.reason === "not-configured" || isTurnstileOutage(human.reason)) {
      log().warn({ reason: human.reason }, "report refused: security check unavailable");
      throw new AppError("UNAVAILABLE", MODERATION_MESSAGES.checkDown, undefined, {
        retryAfterSec: UNAVAILABLE_RETRY_SEC,
      });
    }
    throw turnstileRefusal();
  }

  const place = await takeReportPlace(scope.userId, deps.now);
  let answer: ReportAnswer;
  try {
    const targetId = await reportTarget(scope, input);
    const reportId = newId();
    const result = await transaction(scope, async (tx) => {
      const r = await callReport(scope, tx, {
        kind: input.kind,
        targetId,
        reason: input.reason,
        details: input.details,
        reportId,
        itemId: newId(),
      });
      if (r.outcome === "ok")
        await insertReportReceived(scope, tx, {
          id: newId(),
          payload: NOTIFICATION_TYPES.report_received.payload.parse({
            reportId,
            kind: input.kind,
          }),
          createdAt: new Date(),
        });
      return r.outcome;
    });
    answer = reportAnswer(result, input.kind);
  } catch (err) {
    await place.giveBack();
    throw err;
  }
  if (answer.repeat) await place.giveBack();
  return answer;
}

/** The definer's target id: a seller's public code becomes their id (null when this viewer can't see them). */
async function reportTarget(scope: CustomerScope | ShopScope, input: ReportInput): Promise<string> {
  if (input.kind !== "seller") return input.targetId;
  if (scope.kind !== "customer") throw new AppError("FORBIDDEN");
  const seller = await readSellerByCode(scope, input.sellerCode);
  if (!seller) throw new AppError("NOT_FOUND", MODERATION_MESSAGES.notFound);
  return seller.sellerId;
}

function reportAnswer(
  outcome: Awaited<ReturnType<typeof callReport>>["outcome"],
  kind: ReportKind,
): ReportAnswer {
  switch (outcome) {
    case "ok":
      return { acknowledged: REPORT_ACKNOWLEDGEMENT, repeat: false };
    case "repeat":
      return { acknowledged: REPORT_ACKNOWLEDGEMENT, repeat: true };
    case "own":
      throw new AppError("FORBIDDEN", MODERATION_MESSAGES.own);
    case "gone":
      throw new AppError("CONFLICT", MODERATION_MESSAGES.gone);
    case "ended":
      throw new AppError(
        "CONFLICT",
        kind === "offer" ? MODERATION_MESSAGES.offerEnded : MODERATION_MESSAGES.listingEnded,
      );
    case "not_found":
      throw new AppError("NOT_FOUND", MODERATION_MESSAGES.notFound);
  }
}

/** The seller's appeal of an action against them (§4.3, D4, D5, D10: 3 a UK day). */
export async function appealDecision(
  scope: CustomerScope,
  input: AppealInput,
  now?: Date,
): Promise<{ appealId: string }> {
  const place = await takeAppealPlace(scope.userId, now);
  const appealId = newId();
  let outcome: Awaited<ReturnType<typeof callAppeal>>;
  try {
    outcome = await transaction(scope, (tx) =>
      callAppeal(scope, tx, { actionId: input.actionId, text: input.text, appealId }),
    );
  } catch (err) {
    await place.giveBack();
    throw err;
  }
  if (outcome === "ok") return { appealId };
  await place.giveBack();
  if (outcome === "repeat") throw new AppError("CONFLICT", MODERATION_MESSAGES.appealRepeat);
  if (outcome === "expired") throw new AppError("CONFLICT", MODERATION_MESSAGES.appealExpired);
  throw new AppError("NOT_FOUND");
}

export type DecideContext = {
  tx: Transaction;
  ip: string;
  /** Runs after the commit (the Market's cached pages, P4-01 `bumpMarketFeed`). */
  afterCommit: (fn: () => unknown) => void;
  bumpFeed: () => Promise<void>;
};

/**
 * A moderator's decision on an open item (§4.2, D2, D3, D12): approve, remove (reason), warn (reason), suspend
 * (reason) or dismiss. The definer applies it (strikes, the automatic suspension, the snapshot, the listing's state);
 * here, in the same transaction: an offer's removal by P3-06's path, the public-copy job for the photos it changes,
 * the audit row and the notices job. Two moderators at once: the second gets "Already decided".
 */
export async function decideItem(
  scope: AdminScope,
  input: DecideInput,
  ctx: DecideContext,
): Promise<{ actionId: string; suspended: boolean }> {
  assertModerator(scope);
  const { tx } = ctx;
  const actionId = newId();
  const r = await callDecide(scope, tx, {
    itemId: input.itemId,
    action: input.action,
    reason: input.reason,
    expectedVersion: input.expectedVersion,
    actionId,
  });
  switch (r.outcome) {
    case "ok":
      break;
    case "not_found":
      throw new AppError("NOT_FOUND");
    case "already_decided":
      throw new AppError("CONFLICT", MODERATION_MESSAGES.alreadyDecided);
    case "changed":
      throw new AppError("CONFLICT", MODERATION_MESSAGES.changed);
    case "conflict":
      throw new AppError("FORBIDDEN", MODERATION_MESSAGES.reporter);
    case "invalid":
      throw new AppError("VALIDATION", MODERATION_MESSAGES.invalid);
  }
  const item = await readItemFacts(scope, tx, input.itemId);
  if (!item) throw new Error("moderation: a decided item has no row");

  if ((item.kind === "offer" || item.kind === "private_offer_flag") && input.action === "remove")
    await removeOfferOf(scope, item, input.reason ?? "", ctx);
  const marketChanged = await syncPhotos(scope, tx, item, input.action, r.suspended);
  if (marketChanged) ctx.afterCommit(ctx.bumpFeed);

  await audit(tx, {
    actor: scope,
    action: "moderation.decide",
    entity: "moderation_item",
    entityId: input.itemId,
    meta: {
      actionId,
      action: input.action,
      kind: item.kind,
      targetId: item.targetId,
      reason: input.reason,
      suspended: r.suspended,
    },
    ip: ctx.ip,
  });
  await writeOutbox(scope, tx, "notifications", "moderation-notice", { actionId });
  return { actionId, suspended: r.suspended };
}

/** D12: an offer (or a flagged private offer) goes by P3-06's removal; one already ended or removed stays as it is. */
async function removeOfferOf(
  scope: AdminScope,
  item: ItemFacts,
  reason: string,
  ctx: DecideContext,
): Promise<void> {
  if (!OFFER_REMOVERS.includes(scope.role)) throw new AppError("FORBIDDEN");
  try {
    await removeOffer(scope, { offerId: item.targetId, reason, ip: ctx.ip }, ctx.tx);
  } catch (err) {
    // removeOffer finds no running or scheduled offer before it writes anything: the decision still stands.
    if (err instanceof AppError && err.code === "NOT_FOUND") return;
    throw err;
  }
}

/**
 * The public copies a decision changes (P4-01 §9 MUST 6): a listing approved or dismissed goes live, a removed one
 * goes; a suspension hides every open listing of the seller. True when buyers' Market pages changed.
 */
async function syncPhotos(
  scope: AdminScope,
  tx: Transaction,
  item: ItemFacts,
  action: DecideInput["action"],
  suspended: boolean,
): Promise<boolean> {
  let changed = false;
  if (
    item.kind === "listing" &&
    (action === "approve" || action === "dismiss" || action === "remove")
  ) {
    await queueListingPhotoSync(
      scope,
      tx,
      await readPhotoIds(scope, tx, { listingId: item.targetId }),
    );
    changed = true;
  }
  if (suspended && item.subjectUserId) {
    await queueListingPhotoSync(
      scope,
      tx,
      await readPhotoIds(scope, tx, { sellerId: item.subjectUserId }),
    );
    changed = true;
  }
  return changed;
}

/**
 * An appeal's decision by a different moderator (D4, D5): a grant revokes the strike, lifts a suspension it held (or
 * an automatic one now under 3 strikes) and restores a removed listing that hasn't expired; a denial gives a reason.
 */
export async function decideAppeal(
  scope: AdminScope,
  input: AppealDecideInput,
  ctx: DecideContext,
): Promise<{ actionId: string; lifted: boolean; restored: boolean }> {
  assertModerator(scope);
  const { tx } = ctx;
  const actionId = newId();
  const r = await callAppealDecide(scope, tx, {
    appealId: input.appealId,
    grant: input.grant,
    reason: input.reason,
    actionId,
  });
  if (r.outcome === "not_found") throw new AppError("NOT_FOUND");
  if (r.outcome === "already_decided")
    throw new AppError("CONFLICT", MODERATION_MESSAGES.alreadyDecided);
  if (r.outcome === "conflict") throw new AppError("FORBIDDEN", MODERATION_MESSAGES.appealOwn);
  const facts = await readAppealFacts(scope, tx, input.appealId);
  if (!facts) throw new Error("moderation: a decided appeal has no row");

  if (r.restored && facts.kind === "listing")
    await queueListingPhotoSync(
      scope,
      tx,
      await readPhotoIds(scope, tx, { listingId: facts.targetId }),
    );
  if (r.lifted && facts.subjectUserId)
    await queueListingPhotoSync(
      scope,
      tx,
      await readPhotoIds(scope, tx, { sellerId: facts.subjectUserId }),
    );
  if (r.restored || r.lifted) ctx.afterCommit(ctx.bumpFeed);

  await audit(tx, {
    actor: scope,
    action: "moderation.appeal_decide",
    entity: "moderation_appeal",
    entityId: input.appealId,
    meta: {
      actionId,
      granted: input.grant,
      appealedAction: facts.appealedAction,
      kind: facts.kind,
      targetId: facts.targetId,
      reason: input.reason,
      lifted: r.lifted,
      restored: r.restored,
    },
    ip: ctx.ip,
  });
  await writeOutbox(scope, tx, "notifications", "moderation-notice", {
    actionId,
    appeal: { appealId: input.appealId, restored: r.restored },
  });
  return { actionId, lifted: r.lifted, restored: r.restored };
}

/** D11: removal on sight: a moderator opens a listing or seller by link with no report (an open item is reused). */
export async function openOnSight(
  scope: AdminScope,
  ref: OnSightRef,
  ctx: { tx: Transaction; ip: string },
): Promise<{ itemId: string; existing: boolean }> {
  assertModerator(scope);
  const r = await callOpenOnSight(scope, ctx.tx, {
    kind: ref.kind,
    listingId: ref.kind === "listing" ? ref.listingId : null,
    sellerCode: ref.kind === "seller" ? ref.sellerCode : null,
    itemId: newId(),
  });
  if (r.outcome === "not_found" || !r.itemId)
    throw new AppError(
      r.outcome === "gone" ? "CONFLICT" : "NOT_FOUND",
      r.outcome === "gone" ? MODERATION_MESSAGES.onSightGone : MODERATION_MESSAGES.notFound,
    );
  if (r.outcome === "ok")
    await audit(ctx.tx, {
      actor: scope,
      action: "moderation.on_sight_open",
      entity: "moderation_item",
      entityId: r.itemId,
      meta: { kind: ref.kind },
      ip: ctx.ip,
    });
  return { itemId: r.itemId, existing: r.outcome === "open" };
}
