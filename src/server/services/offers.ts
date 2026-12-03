import "server-only";
import { newId } from "@/lib/id";
import {
  checkLiveEnd,
  checkOfferLength,
  checkShopOfferWindow,
  dropEndsAt,
  OFFER_MESSAGES,
  type OfferAudience,
  type OfferKind,
  offerPhase,
  type OfferSegment,
} from "@/lib/offers/rules";
import type { PlanAction } from "@/lib/plan-state";
import type { ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError } from "@/server/errors";
import {
  attachOfferBanner,
  canManageOffers,
  deleteDraftRow,
  insertOffer,
  lockOffer,
  type OfferFields,
  type OfferRecord,
  readOfferBanner,
  updateOfferRow,
} from "@/server/repos/offers";
import { audit } from "./audit";
import { assertPlanAllows } from "./plan-guard";

/**
 * Offers and the Daily Drop (P3-04, PRODUCT §2, §8, §15; plan `docs/phases/P3-04-plan.md` §2–3). Every call runs
 * in the action's transaction with an injected clock (`now`): the owner, or staff the owner allowed
 * (`can_manage_offers`, read live), may create, edit, publish, end early and delete drafts; everyone else is
 * FORBIDDEN. Every write but End early checks the plan first (C-137: `offer-create` / `daily-drop`; stopping an
 * offer never adds exposure, so it is allowed in every state). The database repeats the walls (0065: CHECKs,
 * `offers_guard`, RLS, one Drop per UK day) and is the last word under concurrency.
 */

/** What the form sends for a new offer or an edit (already validated by zod; kind only on create). */
export type OfferInput = {
  title: string;
  description: string;
  terms: string | null;
  bannerUploadId: string | null;
  /** A shop offer's start: now (at publish), or an instant. A Drop ignores it (it starts at publish). */
  startsAt: Date | "now";
  /** A shop offer's exclusive end (null only in a draft). A Drop ignores it (next UK midnight). */
  endsAt: Date | null;
  audience: OfferAudience;
  audienceSegment: OfferSegment | null;
  ageRestricted: boolean;
  claimsPerCustomer: number;
  stockLimit: number | null;
  notify: boolean;
};

export type OfferResult = { offerId: string; status: OfferRecord["status"] };

const planActionOf = (kind: OfferKind): PlanAction =>
  kind === "daily_drop" ? "daily-drop" : "offer-create";

const invalid = (field: string, message: string): AppError =>
  new AppError("VALIDATION", message, { [field]: [message] });

/** Owner, or active staff with the permission (read from the database on every call). */
async function assertCanManage(scope: ShopScope, tx: Transaction): Promise<void> {
  if (!(await canManageOffers(scope, tx))) {
    throw new AppError("FORBIDDEN", OFFER_MESSAGES.noPermission);
  }
}

/** The one-Drop-per-UK-day index (and nothing else) becomes the friendly CONFLICT; anything else is re-thrown. */
async function mapDropConflict<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const { code, constraint } = pgError(err);
    if (code === PG.UNIQUE_VIOLATION && constraint === "offers_daily_drop_day_uq") {
      throw new AppError("CONFLICT", OFFER_MESSAGES.dropTaken);
    }
    throw err;
  }
}

/**
 * A banner the offer is about to name: this shop's `offer_banner`, ready, and attached (a fresh one is attached
 * now; a Re-post's is already). Null passes (a draft may have none).
 */
async function attachBanner(scope: ShopScope, id: string | null, tx: Transaction): Promise<void> {
  if (id === null) return;
  const banner = await readOfferBanner(scope, id, tx);
  if (!banner || banner.released || banner.status !== "ready") {
    throw invalid("bannerUploadId", OFFER_MESSAGES.bannerNotReady);
  }
  if (!banner.attached && !(await attachOfferBanner(scope, id, tx))) {
    throw invalid("bannerUploadId", OFFER_MESSAGES.bannerExpired);
  }
}

/** A draft's columns: no time-of-day rule yet (publish runs them), only the shape the CHECKs need. */
function draftFields(kind: OfferKind, input: OfferInput): OfferFields {
  const shop = kind === "shop";
  const startsAt = shop && input.startsAt !== "now" ? input.startsAt : null;
  const endsAt = shop ? input.endsAt : null;
  if (startsAt && endsAt) {
    const problem = checkOfferLength(startsAt, endsAt);
    if (problem) throw invalid("endsAt", problem);
  }
  return {
    title: input.title,
    description: input.description,
    terms: input.terms,
    bannerUploadId: input.bannerUploadId,
    startsAt,
    endsAt,
    audience: input.audience,
    audienceSegment: input.audience === "segment" ? input.audienceSegment : null,
    ageRestricted: input.ageRestricted,
    claimsPerCustomer: input.claimsPerCustomer,
    stockLimit: input.stockLimit,
    notify: input.notify,
  };
}

/** Draft → live: every rule again with the clock at publish. Returns the times to store. */
function publishTimes(offer: OfferRecord, now: Date): { startsAt: Date; endsAt: Date } {
  if (!offer.bannerUploadId) throw invalid("bannerUploadId", OFFER_MESSAGES.bannerNeeded);
  if (offer.kind === "daily_drop") return { startsAt: now, endsAt: dropEndsAt(now) };
  if (!offer.endsAt) throw invalid("endsAt", OFFER_MESSAGES.datesNeeded);
  const window = checkShopOfferWindow({ start: offer.startsAt ?? "now", end: offer.endsAt, now });
  if (!window.ok) throw invalid(window.field, window.message);
  return { startsAt: window.startsAt, endsAt: window.endsAt };
}

async function publishLocked(
  scope: ShopScope,
  offer: OfferRecord,
  tx: Transaction,
  now: Date,
): Promise<OfferRecord> {
  const times = publishTimes(offer, now);
  await attachBanner(scope, offer.bannerUploadId, tx);
  return mapDropConflict(() => updateOfferRow(scope, offer.id, { status: "live", ...times }, tx));
}

export async function createOffer(
  scope: ShopScope,
  input: OfferInput & { kind: OfferKind; publish: boolean; ip: string },
  tx: Transaction,
  now: Date = new Date(),
): Promise<OfferResult> {
  await assertCanManage(scope, tx);
  await assertPlanAllows(scope, tx, planActionOf(input.kind), now);
  const fields = draftFields(input.kind, input);
  await attachBanner(scope, fields.bannerUploadId, tx);
  let offer = await insertOffer(scope, { id: newId(), kind: input.kind, ...fields }, tx);
  if (input.publish) offer = await publishLocked(scope, offer, tx, now);
  await audit(tx, {
    actor: scope,
    action: "offer.create",
    entity: "offer",
    entityId: offer.id,
    meta: { kind: offer.kind, status: offer.status, localDate: offer.localDate },
    ip: input.ip,
  });
  return { offerId: offer.id, status: offer.status };
}

export async function publishOffer(
  scope: ShopScope,
  input: { offerId: string; ip: string },
  tx: Transaction,
  now: Date = new Date(),
): Promise<OfferResult> {
  await assertCanManage(scope, tx);
  const offer = await lockOffer(scope, input.offerId, tx);
  if (!offer) throw new AppError("NOT_FOUND");
  await assertPlanAllows(scope, tx, planActionOf(offer.kind), now);
  if (offer.status !== "draft") throw new AppError("VALIDATION", OFFER_MESSAGES.alreadyLive);
  const live = await publishLocked(scope, offer, tx, now);
  await audit(tx, {
    actor: scope,
    action: "offer.publish",
    entity: "offer",
    entityId: live.id,
    meta: { kind: live.kind, localDate: live.localDate },
    ip: input.ip,
  });
  return { offerId: live.id, status: live.status };
}

/** The columns an edit of a live offer may change, after the live-edit rules (plan §2). */
function liveFields(offer: OfferRecord, input: OfferInput, now: Date): Partial<OfferFields> {
  const segment = input.audience === "segment" ? input.audienceSegment : null;
  if (input.audience !== offer.audience || segment !== offer.audienceSegment) {
    throw invalid("audience", OFFER_MESSAGES.audienceLocked);
  }
  if (offer.ageRestricted && !input.ageRestricted) {
    throw invalid("ageRestricted", OFFER_MESSAGES.ageLocked);
  }
  if (input.claimsPerCustomer < offer.claimsPerCustomer) {
    throw invalid("claimsPerCustomer", OFFER_MESSAGES.claimsLower);
  }
  if (input.stockLimit !== null && input.stockLimit < offer.claimedCount) {
    throw invalid("stockLimit", OFFER_MESSAGES.stockBelowClaims(offer.claimedCount));
  }
  const set: Partial<OfferFields> = {
    title: input.title,
    description: input.description,
    terms: input.terms,
    bannerUploadId: input.bannerUploadId,
    ageRestricted: input.ageRestricted,
    claimsPerCustomer: input.claimsPerCustomer,
    stockLimit: input.stockLimit,
    notify: input.notify,
  };
  if (offer.kind === "daily_drop") return set; // its times are fixed (start at publish, end at UK midnight)
  const { startsAt, endsAt } = offer;
  if (!startsAt || !endsAt)
    throw new Error("a live offer has its times (offers_published_complete)");
  const nextStart = input.startsAt === "now" ? startsAt : input.startsAt;
  const end = input.endsAt ?? endsAt;
  if (nextStart.getTime() !== startsAt.getTime()) {
    if (startsAt.getTime() <= now.getTime()) throw invalid("startsAt", OFFER_MESSAGES.startLocked);
    const window = checkShopOfferWindow({ start: nextStart, end, now });
    if (!window.ok) throw invalid(window.field, window.message);
    return { ...set, startsAt: window.startsAt, endsAt: window.endsAt };
  }
  if (end.getTime() !== endsAt.getTime()) {
    const problem = checkLiveEnd({ startsAt, end, now });
    if (problem) throw invalid("endsAt", problem);
    return { ...set, endsAt: end };
  }
  return set;
}

/** Field changes as `{ field: { from, to } }` for the audit row (title and terms included word for word). */
function changesOf(before: OfferRecord, after: OfferRecord): Record<string, unknown> {
  const keys = [
    "title",
    "description",
    "terms",
    "bannerUploadId",
    "startsAt",
    "endsAt",
    "audience",
    "audienceSegment",
    "ageRestricted",
    "claimsPerCustomer",
    "stockLimit",
    "notify",
  ] as const;
  const out: Record<string, unknown> = {};
  const plain = (v: unknown): unknown => (v instanceof Date ? v.toISOString() : v);
  for (const k of keys) {
    const from = plain(before[k]);
    const to = plain(after[k]);
    if (from !== to) out[k] = { from, to };
  }
  return out;
}

export async function updateOffer(
  scope: ShopScope,
  input: OfferInput & { offerId: string; ip: string },
  tx: Transaction,
  now: Date = new Date(),
): Promise<OfferResult> {
  await assertCanManage(scope, tx);
  const offer = await lockOffer(scope, input.offerId, tx);
  if (!offer) throw new AppError("NOT_FOUND");
  await assertPlanAllows(scope, tx, planActionOf(offer.kind), now);
  const phase = offerPhase(offer, now);
  if (phase === "ended" || phase === "removed") {
    throw new AppError("VALIDATION", OFFER_MESSAGES.notEditable);
  }
  const set =
    offer.status === "draft" ? draftFields(offer.kind, input) : liveFields(offer, input, now);
  if (set.bannerUploadId !== undefined && set.bannerUploadId !== offer.bannerUploadId) {
    await attachBanner(scope, set.bannerUploadId, tx);
  }
  const after = await updateOfferRow(scope, offer.id, set, tx);
  const changes = changesOf(offer, after);
  if (Object.keys(changes).length > 0) {
    await audit(tx, {
      actor: scope,
      action: "offer.update",
      entity: "offer",
      entityId: offer.id,
      meta: { status: offer.status, changes },
      ip: input.ip,
    });
  }
  return { offerId: after.id, status: after.status };
}

/** End early: a live offer (scheduled or running) stops now. Allowed in every plan state (it removes exposure). */
export async function endOfferEarly(
  scope: ShopScope,
  input: { offerId: string; ip: string },
  tx: Transaction,
  now: Date = new Date(),
): Promise<OfferResult> {
  await assertCanManage(scope, tx);
  const offer = await lockOffer(scope, input.offerId, tx);
  if (!offer) throw new AppError("NOT_FOUND");
  const phase = offerPhase(offer, now);
  if (phase !== "scheduled" && phase !== "running") {
    throw new AppError("VALIDATION", OFFER_MESSAGES.notLive);
  }
  const ended = await updateOfferRow(scope, offer.id, { status: "ended", endedAt: now }, tx);
  await audit(tx, {
    actor: scope,
    action: "offer.end_early",
    entity: "offer",
    entityId: offer.id,
    meta: { kind: offer.kind, phase },
    ip: input.ip,
  });
  return { offerId: ended.id, status: ended.status };
}

export async function deleteDraft(
  scope: ShopScope,
  input: { offerId: string; ip: string },
  tx: Transaction,
  now: Date = new Date(),
): Promise<{ deleted: true }> {
  await assertCanManage(scope, tx);
  const offer = await lockOffer(scope, input.offerId, tx);
  if (!offer) throw new AppError("NOT_FOUND");
  await assertPlanAllows(scope, tx, planActionOf(offer.kind), now);
  if (offer.status !== "draft") throw new AppError("VALIDATION", OFFER_MESSAGES.notDraft);
  if (!(await deleteDraftRow(scope, offer.id, tx))) throw new AppError("NOT_FOUND");
  await audit(tx, {
    actor: scope,
    action: "offer.delete_draft",
    entity: "offer",
    entityId: offer.id,
    meta: { kind: offer.kind },
    ip: input.ip,
  });
  return { deleted: true };
}
