import "server-only";
import { newId } from "@/lib/id";
import type {
  AppealDecideInput,
  AppealInput,
  DecideInput,
  OnSightRef,
} from "@/lib/moderation/input";
import type { AdminScope, CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { transaction } from "@/server/repos/_base";
import {
  callAppeal,
  callAppealDecide,
  callDecide,
  callOpenOnSight,
  type ItemFacts,
  readAppealFacts,
  readItemFacts,
  readPhotoIds,
} from "@/server/repos/moderation";
import { audit } from "./audit";
import { queueListingPhotoSync } from "./listing-photos";
import { takeAppealPlace } from "./moderation-limits";
import { MODERATION_MESSAGES } from "./moderation-messages";
import { OFFER_REMOVERS, removeOffer } from "./offer-claims";

export { MODERATION_MESSAGES } from "./moderation-messages";
export { reportContent, type ReportAnswer, type ReportDeps } from "./moderation-report";

/**
 * Moderation service (P4-04 plan §4–§7, step D; PRODUCT §13, §16; COMPLIANCE §4). Every write is one definer call
 * (migration 0129) in the caller's transaction, plus what the definer leaves to the service there (DECISIONS 11 Dec
 * step C (2)): the reporter's acknowledgement row, the audit row, the `notifications:moderation-notice` job, a
 * removed offer (P3-06's path) and the listing photos' public-copy job. Walls, in order: the action's schema, the
 * role (here again), Turnstile (reports), the day and hour allowances (fail closed, a place given back for anything
 * that didn't happen), then the definer's own checks (scope, target state, one decision, different moderator).
 */

const MODERATORS: readonly AdminScope["role"][] = ["owner", "moderator"];

function assertModerator(scope: AdminScope): void {
  if (!MODERATORS.includes(scope.role)) throw new AppError("FORBIDDEN");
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
    case "held":
      throw new AppError("VALIDATION", MODERATION_MESSAGES.held);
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

/** D12: an offer (or a flagged private offer) goes by P3-06's removal (live or ended); one already removed stays. */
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
    // removeOffer finds no live or ended offer (already removed) before it writes anything: the decision still stands.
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
