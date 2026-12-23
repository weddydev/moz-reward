import "server-only";
import { offerNoticeLine } from "@/lib/announcements";
import type { CountryCode } from "@/lib/countries";
import { formatTime } from "@/lib/format-date";
import { newId } from "@/lib/id";
import { BANNER_SPEC, type BannerSpec } from "@/lib/offers/banner-spec";
import {
  checkLiveEnd,
  checkOfferLength,
  checkShopOfferWindow,
  dropEndsAt,
  type OfferPhase,
  OFFER_MESSAGES,
  type OfferAudience,
  type OfferKind,
  offerPhase,
  type OfferSegment,
  repostSource,
} from "@/lib/offers/rules";
import type { PlanAction } from "@/lib/plan-state";
import { addDays, londonDate } from "@/lib/time";
import { displayVariant, type UploadVariant } from "@/lib/uploads";
import { isViewAs, type ShopReadScope, type ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError } from "@/server/errors";
import { publicImageUrl } from "@/server/images/cdn";
import { readOfferNotice } from "@/server/repos/offer-notices";
import {
  attachOfferBanner,
  canManageOffers,
  deleteDraftRow,
  dropsSince,
  insertOffer,
  listOffers,
  lockOffer,
  type OfferFields,
  type OfferRecord,
  readBanners,
  readOffer,
  readOfferBanner,
  type OfferShop,
  readOfferShop,
  updateOfferRow,
} from "@/server/repos/offers";
import { readShopCountry } from "@/server/repos/shop-settings";
import { limitOrThrow } from "@/server/security/rate-limit";
import { audit } from "./audit";
import {
  dropOfferNotice,
  moveOfferNotice,
  type OfferNoticeOutcome,
  planOfferNotice,
} from "./offer-notices";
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

export type OfferResult = {
  offerId: string;
  status: OfferRecord["status"];
  /** P3-08: the offer's notification on this write (publish, or a moved start), when it asked for one. */
  notice?: OfferNoticeOutcome;
};

const withNotice = (r: OfferResult, notice: OfferNoticeOutcome | null): OfferResult =>
  notice ? { ...r, notice } : r;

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
async function mapDropConflict<T>(taken: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const { code, constraint } = pgError(err);
    if (code === PG.UNIQUE_VIOLATION && constraint === "offers_daily_drop_day_uq") {
      throw new AppError("CONFLICT", taken);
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

/**
 * Publishes per shop in any 24 hours (FOLLOWUPS, P3-B close review; DECISIONS 7 Dec): far above a real shop's day,
 * low enough that a hijacked account can't flood the feed. Counted after the publish rules and the banner check pass
 * (a Drop already taken today still counts: the index refuses it after); Redis down lets
 * publishing go on (not auth or money: SECURITY §14 states it).
 */
export const OFFER_PUBLISHES_PER_DAY = 20;

async function publishLocked(
  scope: ShopScope,
  offer: OfferRecord,
  tx: Transaction,
  now: Date,
): Promise<OfferRecord> {
  const times = publishTimes(offer, now);
  await attachBanner(scope, offer.bannerUploadId, tx);
  await limitOrThrow({
    key: `offer-publish:shop:${scope.shopId}`,
    max: OFFER_PUBLISHES_PER_DAY,
    windowSec: 86_400,
    now: now.getTime(),
    onError: "open",
  });
  // DI-03: when the next Drop can go up, on the shop's clock (read first: a refused write ends the transaction).
  const country = offer.kind === "daily_drop" ? await readShopCountry(scope, tx) : "GB";
  const taken =
    country === "GB"
      ? OFFER_MESSAGES.dropTaken
      : OFFER_MESSAGES.dropTakenUntil(formatTime(dropEndsAt(now), country));
  return mapDropConflict(taken, () =>
    updateOfferRow(scope, offer.id, { status: "live", ...times }, tx),
  );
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
  const notice = input.publish ? await planOfferNotice(scope, tx, offer, now) : null;
  await audit(tx, {
    actor: scope,
    action: "offer.create",
    entity: "offer",
    entityId: offer.id,
    meta: {
      kind: offer.kind,
      status: offer.status,
      localDate: offer.localDate,
      ...(notice ? { notice: notice.notice } : {}),
    },
    ip: input.ip,
  });
  return withNotice({ offerId: offer.id, status: offer.status }, notice);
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
  const notice = await planOfferNotice(scope, tx, live, now);
  await audit(tx, {
    actor: scope,
    action: "offer.publish",
    entity: "offer",
    entityId: live.id,
    meta: {
      kind: live.kind,
      localDate: live.localDate,
      ...(notice ? { notice: notice.notice } : {}),
    },
    ip: input.ip,
  });
  return withNotice({ offerId: live.id, status: live.status }, notice);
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
  // A published offer always shows a picture (offers_published_complete): say so instead of failing the CHECK.
  if (input.bannerUploadId === null) throw invalid("bannerUploadId", OFFER_MESSAGES.bannerNeeded);
  const set: Partial<OfferFields> = {
    title: input.title,
    description: input.description,
    terms: input.terms,
    bannerUploadId: input.bannerUploadId,
    ageRestricted: input.ageRestricted,
    claimsPerCustomer: input.claimsPerCustomer,
    stockLimit: input.stockLimit,
  };
  // `notify` acts at publish only (P3-08 step B): a live offer keeps the choice it was published with.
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
  // A live offer's later start moved: its scheduled notification moves with it.
  const moved =
    offer.status === "live" && after.startsAt?.getTime() !== offer.startsAt?.getTime()
      ? await moveOfferNotice(scope, tx, after, now)
      : null;
  const changes = changesOf(offer, after);
  if (Object.keys(changes).length > 0) {
    await audit(tx, {
      actor: scope,
      action: "offer.update",
      entity: "offer",
      entityId: offer.id,
      meta: { status: offer.status, changes, ...(moved ? { notice: moved.notice } : {}) },
      ip: input.ip,
    });
  }
  return withNotice({ offerId: after.id, status: after.status }, moved);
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
  const noticeDropped = await dropOfferNotice(scope, tx, offer.id);
  await audit(tx, {
    actor: scope,
    action: "offer.end_early",
    entity: "offer",
    entityId: offer.id,
    meta: { kind: offer.kind, phase, ...(noticeDropped ? { noticeDropped } : {}) },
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

/* ------------------------------------------------------------------------------------------------------------ */
/* Reads for the Offers pages (P3-04 step D). The team reads (an admin viewing the shop too); writes stay above.  */

/** How many offers the Offers page lists (newest first; the tabs filter these). */
export const OFFERS_PAGE_LIMIT = 200;

export type BannerView = { uploadId: string; url: string | null; spec: BannerSpec | null };

export type OfferView = Omit<
  OfferRecord,
  "startsAt" | "endsAt" | "endedAt" | "createdAt" | "updatedAt"
> & {
  startsAt: string | null;
  endsAt: string | null;
  endedAt: string | null;
  createdAt: string;
  phase: OfferPhase;
  banner: BannerView | null;
};

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

function bannerViewOf(row: {
  id: string;
  status: string;
  variants: UploadVariant[] | null;
  renderSpec: unknown;
}): BannerView {
  const best = row.status === "ready" && row.variants ? displayVariant(row.variants) : null;
  // A rendered banner reopens in the builder; a spec that no longer parses (a template retired) opens as an image.
  const parsed = row.renderSpec == null ? null : BANNER_SPEC.safeParse(row.renderSpec);
  return {
    uploadId: row.id,
    url: best ? publicImageUrl(best.key) : null,
    spec: parsed?.success ? parsed.data : null,
  };
}

async function viewsOf(scope: ShopReadScope, rows: OfferRecord[], now: Date): Promise<OfferView[]> {
  const ids = [
    ...new Set(rows.map((r) => r.bannerUploadId).filter((x): x is string => x !== null)),
  ];
  const banners = new Map((await readBanners(scope, ids)).map((b) => [b.id, bannerViewOf(b)]));
  return rows.map(({ updatedAt: _updated, ...r }) => ({
    ...r,
    startsAt: iso(r.startsAt),
    endsAt: iso(r.endsAt),
    endedAt: iso(r.endedAt),
    createdAt: r.createdAt.toISOString(),
    phase: offerPhase(r, now),
    banner: r.bannerUploadId ? (banners.get(r.bannerUploadId) ?? null) : null,
  }));
}

/** May this reader change offers? Never in an admin's view; else the owner, or staff with the permission. */
export async function readerCanManage(scope: ShopReadScope): Promise<boolean> {
  if (isViewAs(scope)) return false;
  return canManageOffers(scope);
}

export type OffersPage = {
  /** The shop's country: the page's times are on its clock (DI-03). */
  country: CountryCode;
  offers: OfferView[];
  canManage: boolean;
  /** Yesterday's Drop when today has none (the Re-post card), else null. */
  repost: OfferView | null;
  /** Today's (UK) Drop is already published: the Daily Drop type is off until midnight. */
  dropTakenToday: boolean;
};

export async function loadOffersPage(
  scope: ShopReadScope,
  now: Date = new Date(),
): Promise<OffersPage> {
  const today = londonDate(now);
  const [rows, drops, canManage, country] = await Promise.all([
    listOffers(scope, OFFERS_PAGE_LIMIT),
    dropsSince(scope, addDays(today, -1)),
    readerCanManage(scope),
    readShopCountry(scope),
  ]);
  const offers = await viewsOf(scope, rows, now);
  const source = repostSource(drops, now);
  const repost = source
    ? (offers.find((o) => o.id === source.id) ?? (await viewsOf(scope, [source], now))[0] ?? null)
    : null;
  return {
    country,
    offers,
    canManage,
    repost,
    dropTakenToday: drops.some((d) => d.status !== "draft" && d.localDate === today),
  };
}

export type OfferEditor = {
  /** The shop's country, from its row: the form's dates and times are on its clock (DI-03). */
  country: CountryCode;
  offer: OfferView | null;
  canManage: boolean;
  dropTakenToday: boolean;
  shop: OfferShop;
  /** P3-08: what happened to a published offer's notification, in a line (null: a draft, or none asked for). */
  noticeLine: string | null;
};

/**
 * One offer for its page (edit, or the source of a copy: `?from=` / Re-post). Null offer when the id isn't one of
 * the shop's (the page 404s); a removed offer is never a copy's source.
 */
export async function loadOfferEditor(
  scope: ShopReadScope,
  offerId: string | null,
  now: Date = new Date(),
): Promise<OfferEditor> {
  const today = londonDate(now);
  const [row, drops, canManage, shop, country] = await Promise.all([
    offerId ? readOffer(scope, offerId) : Promise.resolve(null),
    dropsSince(scope, today),
    readerCanManage(scope),
    readOfferShop(scope),
    readShopCountry(scope),
  ]);
  const offer = row ? ((await viewsOf(scope, [row], now))[0] ?? null) : null;
  const notice = row && row.status !== "draft" ? await readOfferNotice(scope, row.id) : null;
  // An 18+ offer's notice reaches confirmed adults only, so its count stays with us (P5-06 M1); so does a group's,
  // which can be one member.
  const noticeLine =
    row && row.status !== "draft"
      ? offerNoticeLine(
          row.notify,
          notice && (row.ageRestricted || row.audience === "segment")
            ? { ...notice, recipientCount: null }
            : notice,
          now,
          country,
        )
      : null;
  return {
    country,
    offer,
    noticeLine,
    canManage,
    dropTakenToday: drops.some((d) => d.status !== "draft" && d.localDate === today),
    shop: shop ?? { name: "", logoUrl: null, town: null, category: "other" },
  };
}
