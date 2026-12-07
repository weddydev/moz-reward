import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ShopId } from "@/lib/brand";
import { newId } from "@/lib/id";
import { BANNER_SPEC } from "@/lib/offers/banner-spec";
import { dropDay, dropEndsAt, OFFER_MESSAGES, repostSource } from "@/lib/offers/rules";
import { addLondonDays, londonDate } from "@/lib/time";
import { mintShopScope, type ShopScope } from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import { auditLogs, offers, shopStaff, uploads } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { transaction, withScope } from "@/server/repos/_base";
import { dropsSince, readOffer } from "@/server/repos/offers";
import {
  createOffer,
  deleteDraft,
  endOfferEarly,
  loadOfferEditor,
  loadOffersPage,
  OFFER_PUBLISHES_PER_DAY,
  type OfferInput,
  publishOffer,
  updateOffer,
} from "@/server/services/offers";
import { updateStaffMember } from "@/server/services/staff";
import { issueUpload, renderBannerUpload } from "@/server/services/uploads";
import { makeShop, makeStaff, makeUser, setShopStatus } from "@/server/testing/factories";

/**
 * P3-04 step B (plan docs/phases/P3-04-plan.md §1–3, §7): offers and Daily Drops through the service with an
 * injected clock, and the database walls (CHECKs, offers_guard, RLS, the one-Drop-per-UK-day index) on their own.
 */

const IP = "local";
const RENDER_SPEC = {
  template: "crown",
  headline: "Free cookie",
  subtext: "",
  style: "display",
  align: "center",
  colour: "ink",
};
const T = new Date("2027-02-10T09:00:00Z");
const MIN = 60_000;

type Team = { shopId: ShopId; owner: ShopScope; staff: ShopScope; staffRowId: string };

async function team(opts: { staffCanManage?: boolean } = {}): Promise<Team> {
  const shop = await makeShop();
  const o = await makeUser({ name: "Olivia Owner" });
  const s = await makeUser({ name: "Sam Staff" });
  await makeStaff(shop.id, o.id, "owner");
  const row = await makeStaff(shop.id, s.id, "staff", {
    canManageOffers: opts.staffCanManage ?? false,
  });
  return {
    shopId: shop.id,
    owner: mintShopScope({ userId: o.id, shopId: shop.id, role: "owner" }),
    staff: mintShopScope({ userId: s.id, shopId: shop.id, role: "staff" }),
    staffRowId: row.id,
  };
}

/** A processed `offer_banner` upload as the image job leaves it (`ready`), written past the guards. */
async function banner(scope: ShopScope, opts: { processedAgoMs?: number } = {}): Promise<string> {
  const id = newId();
  const at = new Date(Date.now() - (opts.processedAgoMs ?? MIN));
  await db()
    .insert(uploads)
    .values({
      id,
      shopId: scope.shopId,
      requestedBy: scope.userId,
      purpose: "offer_banner",
      contentType: "image/png",
      size: 1_000,
      status: "ready",
      expiresAt: new Date(at.getTime() - MIN),
      etag: '"e"',
      submittedAt: at,
      processedAt: at,
      variants: [{ format: "webp", width: 1280, height: 720, key: `public/shops/${id}/b.webp` }],
    });
  return id;
}

const fields = (over: Partial<OfferInput> = {}): OfferInput => ({
  title: "Free cookie with any coffee",
  description: "Any hot drink, all week.",
  terms: "One per visit.",
  bannerUploadId: null,
  startsAt: "now",
  endsAt: addLondonDays(T, 7),
  audience: "all",
  audienceSegment: null,
  ageRestricted: false,
  claimsPerCustomer: 1,
  stockLimit: null,
  notify: false,
  ...over,
});

const create = (
  scope: ShopScope,
  input: Partial<OfferInput> & { kind?: "shop" | "daily_drop"; publish?: boolean },
  now: Date = T,
) =>
  transaction(scope, (tx) =>
    createOffer(
      scope,
      { ...fields(input), kind: input.kind ?? "shop", publish: input.publish ?? true, ip: IP },
      tx,
      now,
    ),
  );

const drop = async (scope: ShopScope, now: Date, over: Partial<OfferInput> = {}) =>
  create(scope, { kind: "daily_drop", bannerUploadId: await banner(scope), ...over }, now);

const edit = (scope: ShopScope, offerId: string, over: Partial<OfferInput>, now: Date = T) =>
  transaction(scope, (tx) => updateOffer(scope, { ...fields(over), offerId, ip: IP }, tx, now));

/** The AppError code, or the SQLSTATE of a database refusal, or undefined when it succeeded. */
async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function appError(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

async function messageOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.message;
    throw err;
  }
  return undefined;
}

async function constraintOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { constraint_name?: string; cause?: { constraint_name?: string } };
    return e.cause?.constraint_name ?? e.constraint_name;
  }
  return undefined;
}

const row = async (id: string) => {
  const [r] = await db().select().from(offers).where(eq(offers.id, id));
  if (!r) throw new Error("no offer");
  return r;
};

/** A raw row for the CHECK tests (superuser: past RLS; the guard and CHECKs still run). */
const rawInsert = (shopId: string, over: Partial<typeof offers.$inferInsert>) =>
  db()
    .insert(offers)
    .values({
      shopId,
      kind: "shop",
      status: "draft",
      title: "A title",
      description: "A description",
      ...over,
    });

describe("[P3-04] Daily Drop: one per shop per UK date", () => {
  it("[P3-04] a second Drop the same UK day is refused with the friendly message, also after the first ended early", async () => {
    const t = await team();
    const first = await drop(t.owner, T);
    expect(first.status).toBe("live");
    const r = await row(first.offerId);
    expect(r.localDate).toBe("2027-02-10");
    expect(r.endsAt?.toISOString()).toBe("2027-02-11T00:00:00.000Z");

    expect(await messageOf(() => drop(t.owner, new Date(T.getTime() + 3 * 60 * MIN)))).toBe(
      OFFER_MESSAGES.dropTaken,
    );
    await transaction(t.owner, (tx) =>
      endOfferEarly(t.owner, { offerId: first.offerId, ip: IP }, tx, new Date(T.getTime() + MIN)),
    );
    expect(await codeOf(() => drop(t.owner, new Date(T.getTime() + 5 * 60 * MIN)))).toBe(
      "CONFLICT",
    );
    // The next UK day is free again.
    expect((await drop(t.owner, new Date("2027-02-11T00:00:00Z"))).status).toBe("live");
  });

  it("[P3-04] the index itself refuses a raw second Drop (removed ones count too)", async () => {
    const t = await team();
    const b = await banner(t.owner);
    const values = {
      kind: "daily_drop" as const,
      status: "live" as const,
      bannerUploadId: b,
      startsAt: T,
      endsAt: dropEndsAt(T),
    };
    const id = newId();
    await rawInsert(t.shopId, { id, ...values });
    expect(await constraintOf(() => rawInsert(t.shopId, values))).toBe("offers_daily_drop_day_uq");
    await db()
      .update(offers)
      .set({ status: "removed", removedAt: T, removedReason: "policy" })
      .where(eq(offers.id, id));
    expect(await constraintOf(() => rawInsert(t.shopId, values))).toBe("offers_daily_drop_day_uq");
    expect(await codeOf(() => drop(t.owner, new Date(T.getTime() + MIN)))).toBe("CONFLICT");
    // Drafts don't take the day.
    await rawInsert(t.shopId, { kind: "daily_drop" });
    await rawInsert(t.shopId, { kind: "daily_drop" });
  });

  it.each([
    ["23:59:59 GMT", "2027-01-15T23:59:59Z"],
    ["00:00:00 GMT", "2027-01-16T00:00:00Z"],
    ["spring change day 00:00", "2027-03-28T00:00:00Z"],
    ["spring change day 23:59:59", "2027-03-28T22:59:59Z"],
    ["autumn change day 00:00", "2027-10-30T23:00:00Z"],
    ["autumn change day 23:59:59", "2027-10-31T23:59:59Z"],
    ["spring 2026 change day", "2026-03-29T12:00:00Z"],
    ["autumn 2026 change day", "2026-10-25T12:00:00Z"],
  ])(
    "[P3-04] a Drop published at %s belongs to its UK creation date (SQL and TypeScript agree)",
    async (_label, iso) => {
      const t = await team();
      const now = new Date(iso);
      const r = await row((await drop(t.owner, now)).offerId);
      expect(r.localDate).toBe(dropDay(now));
      expect(r.endsAt?.toISOString()).toBe(dropEndsAt(now).toISOString());
    },
  );

  it("[P3-04] two owners publishing a Drop at once: exactly one wins (the index decides)", async () => {
    const t = await team();
    const o2 = await makeUser({ name: "Second Owner" });
    await makeStaff(t.shopId, o2.id, "owner");
    const owner2 = mintShopScope({ userId: o2.id, shopId: t.shopId, role: "owner" });
    const [b1, b2] = [await banner(t.owner), await banner(owner2)];
    const results = await Promise.all([
      codeOf(() => create(t.owner, { kind: "daily_drop", bannerUploadId: b1 })),
      codeOf(() => create(owner2, { kind: "daily_drop", bannerUploadId: b2 })),
    ]);
    expect(results.sort()).toEqual(["CONFLICT", undefined].sort());
    const live = await db()
      .select({ id: offers.id })
      .from(offers)
      .where(and(eq(offers.shopId, t.shopId), eq(offers.status, "live")));
    expect(live).toHaveLength(1);
  });

  it("[P3-04] an age-restricted Daily Drop publishes with the flag", async () => {
    const t = await team();
    const r = await row((await drop(t.owner, T, { ageRestricted: true })).offerId);
    expect(r).toMatchObject({ status: "live", ageRestricted: true, kind: "daily_drop" });
  });

  it("[P3-04] a Drop ignores start/end input and its times can't be edited", async () => {
    const t = await team();
    const d = await drop(t.owner, T, { startsAt: new Date("2027-03-01T00:00:00Z") });
    const r = await row(d.offerId);
    expect(r.startsAt?.toISOString()).toBe(T.toISOString());
    await edit(t.owner, d.offerId, { title: "New title", bannerUploadId: r.bannerUploadId });
    const after = await row(d.offerId);
    expect(after.title).toBe("New title");
    expect(after.endsAt?.toISOString()).toBe(r.endsAt?.toISOString());
  });

  it("[P3-04] Re-post: yesterday's Drop is offered when today has none, hidden otherwise; the copy shares the banner", async () => {
    const t = await team();
    const yesterday = new Date("2027-02-09T18:00:00Z");
    const first = await drop(t.owner, yesterday);
    const src = repostSource(await dropsSince(t.owner, "2027-02-09"), T);
    if (!src) throw new Error("no Re-post source");
    expect(src.id).toBe(first.offerId);
    const copy = await create(t.owner, {
      kind: "daily_drop",
      title: src.title,
      description: src.description,
      bannerUploadId: src.bannerUploadId,
    });
    expect(copy.status).toBe("live");
    expect((await row(copy.offerId)).bannerUploadId).toBe(src.bannerUploadId);
    expect(repostSource(await dropsSince(t.owner, "2027-02-09"), T)).toBeNull();

    const none = await team();
    await drop(none.owner, new Date("2027-02-08T12:00:00Z"));
    expect(repostSource(await dropsSince(none.owner, "2027-02-08"), T)).toBeNull();
  });
});

describe("[P3-04] shop offer validity (server-side, injected clock)", () => {
  it("[P3-04] 'now' and 1–30 London days are accepted; < 1 day, 30 days + 1 min and a past start are refused", async () => {
    const t = await team();
    const b = await banner(t.owner);
    expect((await create(t.owner, { bannerUploadId: b, endsAt: addLondonDays(T, 1) })).status).toBe(
      "live",
    );
    expect(
      (await create(t.owner, { bannerUploadId: b, endsAt: addLondonDays(T, 30) })).status,
    ).toBe("live");
    const short = new Date(addLondonDays(T, 1).getTime() - MIN);
    expect(await messageOf(() => create(t.owner, { bannerUploadId: b, endsAt: short }))).toBe(
      OFFER_MESSAGES.tooShort,
    );
    const long = new Date(addLondonDays(T, 30).getTime() + MIN);
    expect(await messageOf(() => create(t.owner, { bannerUploadId: b, endsAt: long }))).toBe(
      OFFER_MESSAGES.tooLong,
    );
    const past = new Date(T.getTime() - MIN);
    expect(
      await messageOf(() =>
        create(t.owner, { bannerUploadId: b, startsAt: past, endsAt: addLondonDays(T, 2) }),
      ),
    ).toBe(OFFER_MESSAGES.startPast);
  });

  it.each([
    ["spring 2027", "2027-03-20T12:00:00Z", "2027-03-01T12:00:00Z"],
    ["autumn 2027", "2027-10-20T11:00:00Z", "2027-10-10T11:00:00Z"],
  ])(
    "[P3-04] 30 days across the %s clock change is allowed (the DB window CHECK agrees); +1 min refused",
    async (_l, startIso, nowIso) => {
      const t = await team();
      const b = await banner(t.owner);
      const start = new Date(startIso);
      const now = new Date(nowIso);
      const end = addLondonDays(start, 30);
      const ok = await create(t.owner, { bannerUploadId: b, startsAt: start, endsAt: end }, now);
      expect(ok.status).toBe("live");
      expect(
        await codeOf(() =>
          create(
            t.owner,
            { bannerUploadId: b, startsAt: start, endsAt: new Date(end.getTime() + MIN) },
            now,
          ),
        ),
      ).toBe("VALIDATION");
    },
  );

  it("[P3-04] a draft saves without a banner or dates; publishing it runs every rule with the publish clock", async () => {
    const t = await team();
    const d = await create(t.owner, { publish: false, endsAt: null });
    expect(d.status).toBe("draft");
    const pub = (now: Date) =>
      transaction(t.owner, (tx) => publishOffer(t.owner, { offerId: d.offerId, ip: IP }, tx, now));
    expect(await messageOf(() => pub(T))).toBe(OFFER_MESSAGES.bannerNeeded);
    await edit(t.owner, d.offerId, { bannerUploadId: await banner(t.owner), endsAt: null });
    expect(await messageOf(() => pub(T))).toBe(OFFER_MESSAGES.datesNeeded);
    await edit(t.owner, d.offerId, {
      bannerUploadId: (await row(d.offerId)).bannerUploadId,
      endsAt: addLondonDays(T, 3),
    });
    // Two days later the saved end is only a day away... still ≥ 1 day from "now"? 3 − 2.5 < 1 → refused.
    expect(
      await messageOf(() => pub(new Date(addLondonDays(T, 2).getTime() + 12 * 60 * MIN))),
    ).toBe(OFFER_MESSAGES.tooShort);
    expect((await pub(T)).status).toBe("live");
    const r = await row(d.offerId);
    expect(r.startsAt?.toISOString()).toBe(T.toISOString());
    expect(await messageOf(() => pub(T))).toBe(OFFER_MESSAGES.alreadyLive);
    // P2-15 audit checklist: one "offer.publish" row by the publishing owner.
    const published = await db()
      .select({ actorId: auditLogs.actorId })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "offer.publish"), eq(auditLogs.entityId, d.offerId)));
    expect(published).toEqual([{ actorId: t.owner.userId }]);
  });

  it("[P3-04] a banner must be this shop's ready offer banner, attached on first use", async () => {
    const t = await team();
    const other = await team();
    const foreign = await banner(other.owner);
    expect(await codeOf(() => create(t.owner, { bannerUploadId: foreign }))).toBe("VALIDATION");
    const old = await banner(t.owner, { processedAgoMs: 21 * 60 * 60 * 1000 });
    expect(await messageOf(() => create(t.owner, { bannerUploadId: old }))).toBe(
      OFFER_MESSAGES.bannerExpired,
    );
    const fresh = await banner(t.owner);
    await create(t.owner, { bannerUploadId: fresh });
    const [u] = await db().select().from(uploads).where(eq(uploads.id, fresh));
    expect(u?.attachedAt).not.toBeNull();
  });
});

describe("[P3-04] field limits at the database (second wall)", () => {
  it("[P3-04] a 61-character title, 301 description and 501 terms are refused by the CHECK", async () => {
    const t = await team();
    expect(await constraintOf(() => rawInsert(t.shopId, { title: "W".repeat(61) }))).toBe(
      "offers_text_lengths",
    );
    expect(await constraintOf(() => rawInsert(t.shopId, { description: "d".repeat(301) }))).toBe(
      "offers_text_lengths",
    );
    expect(await constraintOf(() => rawInsert(t.shopId, { terms: "t".repeat(501) }))).toBe(
      "offers_text_lengths",
    );
    await rawInsert(t.shopId, { title: "🎉".repeat(60) }); // code points, as zod counts them
  });

  it("[P3-04] a segment audience names only P2-03's segments (no rating segment); claims and stock ranges", async () => {
    const t = await team();
    for (const s of ["five_star", "rating", "all"]) {
      expect(
        await constraintOf(() => rawInsert(t.shopId, { audience: "segment", audienceSegment: s })),
      ).toBe("offers_audience_segment");
    }
    await rawInsert(t.shopId, { audience: "segment", audienceSegment: "lapsed" });
    expect(await constraintOf(() => rawInsert(t.shopId, { claimsPerCustomer: 11 }))).toBe(
      "offers_claims_per_customer",
    );
    expect(await constraintOf(() => rawInsert(t.shopId, { stockLimit: 10_001 }))).toBe(
      "offers_stock",
    );
  });

  it("[P3-04] a published offer needs its dates and banner; a new row can't start ended or claimed", async () => {
    const t = await team();
    expect(await constraintOf(() => rawInsert(t.shopId, { status: "live" }))).toBe(
      "offers_published_complete",
    );
    expect(await codeOf(() => rawInsert(t.shopId, { status: "ended", endedAt: T }))).toBe("42501");
    expect(await codeOf(() => rawInsert(t.shopId, { claimedCount: 3 }))).toBe("42501");
  });
});

describe("[P3-04] editing a live offer", () => {
  async function liveOffer() {
    const t = await team();
    const b = await banner(t.owner);
    const o = await create(t.owner, { bannerUploadId: b, terms: "One per visit." });
    return { t, b, id: o.offerId };
  }

  it("[P3-04] title and terms changes are audited before/after; the id (and so every claim code) stays", async () => {
    const { t, b, id } = await liveOffer();
    const res = await edit(t.owner, id, {
      bannerUploadId: b,
      title: "Two cookies with any coffee",
      terms: "Two per visit.",
    });
    expect(res.offerId).toBe(id);
    const [a] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "offer.update"), eq(auditLogs.entityId, id)));
    expect(a?.meta).toMatchObject({
      changes: {
        title: { from: "Free cookie with any coffee", to: "Two cookies with any coffee" },
        terms: { from: "One per visit.", to: "Two per visit." },
      },
    });
  });

  it("[P3-04] kind can't change (the guard), stock can't go below claims, end can't move into the past", async () => {
    const { t, b, id } = await liveOffer();
    expect(
      await codeOf(() =>
        withScope(t.owner, (q) =>
          q.update(offers).set({ kind: "daily_drop" }).where(eq(offers.id, id)),
        ),
      ),
    ).toBe("42501"); // no column grant for kind
    expect(
      await codeOf(() => db().update(offers).set({ kind: "daily_drop" }).where(eq(offers.id, id))),
    ).toBe("42501"); // the guard, for every role
    await db().update(offers).set({ claimedCount: 5 }).where(eq(offers.id, id)); // P3-06 maintains it
    expect(await messageOf(() => edit(t.owner, id, { bannerUploadId: b, stockLimit: 4 }))).toBe(
      OFFER_MESSAGES.stockBelowClaims(5),
    );
    expect(
      await constraintOf(() => db().update(offers).set({ stockLimit: 4 }).where(eq(offers.id, id))),
    ).toBe("offers_stock");
    await edit(t.owner, id, { bannerUploadId: b, stockLimit: 5 });
    const later = new Date(T.getTime() + 2 * 24 * 60 * MIN);
    expect(
      await messageOf(() =>
        edit(t.owner, id, { bannerUploadId: b, stockLimit: 5, endsAt: later }, later),
      ),
    ).toBe(OFFER_MESSAGES.endPast);
  });

  it("[P3-13] a live offer's edit without a banner answers 'add a banner', not a database error", async () => {
    const { t, b, id } = await liveOffer();
    const err = await appError(() => edit(t.owner, id, { bannerUploadId: null }));
    expect(err.code).toBe("VALIDATION");
    expect(err.message).toBe(OFFER_MESSAGES.bannerNeeded);
    expect((await row(id)).bannerUploadId).toBe(b);
  });

  it("[P3-13] a shop publishes at most OFFER_PUBLISHES_PER_DAY offers in 24 hours (drafts still save)", async () => {
    const t = await team();
    const b = await banner(t.owner);
    for (let i = 0; i < OFFER_PUBLISHES_PER_DAY; i += 1)
      await create(t.owner, { bannerUploadId: b });
    const draft = await create(t.owner, { bannerUploadId: b, publish: false });
    const over = await appError(() =>
      transaction(t.owner, (tx) =>
        publishOffer(t.owner, { offerId: draft.offerId, ip: IP }, tx, T),
      ),
    );
    expect(over.code).toBe("RATE_LIMITED");
    expect((await row(draft.offerId)).status).toBe("draft");
    // Another shop is not affected; a day later this one publishes again.
    const other = await team();
    await create(other.owner, { bannerUploadId: await banner(other.owner) });
    const later = new Date(T.getTime() + 24 * 60 * MIN + MIN);
    await transaction(t.owner, (tx) =>
      publishOffer(t.owner, { offerId: draft.offerId, ip: IP }, tx, later),
    );
    expect((await row(draft.offerId)).status).toBe("live");
  });

  it("[P3-04] audience is locked, 18+ only turns on, claims per customer only rise, a started start is fixed", async () => {
    const { t, b, id } = await liveOffer();
    const base = { bannerUploadId: b };
    expect(await messageOf(() => edit(t.owner, id, { ...base, audience: "members" }))).toBe(
      OFFER_MESSAGES.audienceLocked,
    );
    await edit(t.owner, id, { ...base, ageRestricted: true, claimsPerCustomer: 3 });
    expect(await messageOf(() => edit(t.owner, id, { ...base, ageRestricted: false }))).toBe(
      OFFER_MESSAGES.ageLocked,
    );
    expect(
      await messageOf(() =>
        edit(t.owner, id, { ...base, ageRestricted: true, claimsPerCustomer: 2 }),
      ),
    ).toBe(OFFER_MESSAGES.claimsLower);
    expect(
      await messageOf(() =>
        edit(t.owner, id, {
          ...base,
          ageRestricted: true,
          claimsPerCustomer: 3,
          startsAt: addLondonDays(T, 1),
          endsAt: addLondonDays(T, 5),
        }),
      ),
    ).toBe(OFFER_MESSAGES.startLocked);
    // The guard says the same for every role (a check violation).
    for (const set of [
      { ageRestricted: false },
      { audience: "members" as const },
      { claimsPerCustomer: 1 },
    ]) {
      expect(await codeOf(() => db().update(offers).set(set).where(eq(offers.id, id)))).toBe(
        "23514",
      );
    }
  });

  it("[P3-04] a scheduled offer's start may move (rules again); End early stops it; an ended offer is frozen", async () => {
    const t = await team();
    const b = await banner(t.owner);
    const start = addLondonDays(T, 2);
    const o = await create(t.owner, {
      bannerUploadId: b,
      startsAt: start,
      endsAt: addLondonDays(start, 3),
    });
    await edit(t.owner, o.offerId, {
      bannerUploadId: b,
      startsAt: addLondonDays(T, 3),
      endsAt: addLondonDays(T, 6),
    });
    expect((await row(o.offerId)).startsAt?.toISOString()).toBe(addLondonDays(T, 3).toISOString());
    await transaction(t.owner, (tx) =>
      endOfferEarly(t.owner, { offerId: o.offerId, ip: IP }, tx, T),
    );
    expect(await row(o.offerId)).toMatchObject({ status: "ended", endedAt: T });
    expect(await messageOf(() => edit(t.owner, o.offerId, { bannerUploadId: b }))).toBe(
      OFFER_MESSAGES.notEditable,
    );
    expect(
      await messageOf(() =>
        transaction(t.owner, (tx) => endOfferEarly(t.owner, { offerId: o.offerId, ip: IP }, tx, T)),
      ),
    ).toBe(OFFER_MESSAGES.notLive);
  });

  it("[P3-04] a draft is deleted; a live offer is not (End early instead)", async () => {
    const t = await team();
    const d = await create(t.owner, { publish: false });
    const del = (id: string) =>
      transaction(t.owner, (tx) => deleteDraft(t.owner, { offerId: id, ip: IP }, tx, T));
    await del(d.offerId);
    expect(await readOffer(t.owner, d.offerId)).toBeNull();
    const live = await create(t.owner, { bannerUploadId: await banner(t.owner) });
    expect(await messageOf(() => del(live.offerId))).toBe(OFFER_MESSAGES.notDraft);
  });

  it("[P3-04] another shop's offer is NOT_FOUND to an owner (scoped lookup + RLS)", async () => {
    const { id } = await liveOffer();
    const other = await team();
    expect(await codeOf(() => edit(other.owner, id, {}))).toBe("NOT_FOUND");
    expect(
      await codeOf(() =>
        transaction(other.owner, (tx) =>
          endOfferEarly(other.owner, { offerId: id, ip: IP }, tx, T),
        ),
      ),
    ).toBe("NOT_FOUND");
    // RLS alone: an UPDATE naming the id changes nothing.
    const n = await withScope(other.owner, (q) =>
      q
        .update(offers)
        .set({ title: "Hijack" })
        .where(eq(offers.id, id))
        .returning({ id: offers.id }),
    );
    expect(n).toHaveLength(0);
  });
});

describe("[P2-13] C-301: an offer's end can't be backdated or moved once set", () => {
  const DAY = 24 * 60 * MIN;
  const ROLLBACK = new Error("rollback");

  async function live() {
    const t = await team();
    const o = await create(t.owner, { bannerUploadId: await banner(t.owner) });
    return { t, id: o.offerId };
  }

  /**
   * Runs `stmt` as a role that isn't the table's owner (moz_rls, given `grants` on offers for this transaction
   * only); the transaction always rolls back. Returns the RETURNING rows, or the refusal's message.
   */
  async function asNonOwner(
    grants: string,
    stmt: ReturnType<typeof sql>,
  ): Promise<{ rows?: Record<string, unknown>[]; error?: string }> {
    let rows: Record<string, unknown>[] = [];
    try {
      await db().transaction(async (tx) => {
        await tx.execute(sql.raw(`GRANT ${grants} ON offers TO moz_rls`));
        await tx.execute(sql`SET LOCAL ROLE moz_rls`);
        rows = [...(await tx.execute(stmt))];
        throw ROLLBACK;
      });
    } catch (err) {
      if (err === ROLLBACK) return { rows };
      const e = err as { message?: string; cause?: { message?: string } };
      return { error: e.cause?.message ?? e.message ?? String(err) };
    }
    return { rows };
  }

  it("[P2-13] C-301 ending with a backdated ended_at stores the time it really ended (the purge clock can't be wound back)", async () => {
    const { t, id } = await live();
    const before = Date.now() - 5_000;
    await withScope(t.owner, (q) =>
      q
        .update(offers)
        .set({ status: "ended", endedAt: new Date(Date.now() - 31 * DAY) })
        .where(eq(offers.id, id)),
    );
    const r = await row(id);
    expect(r.status).toBe("ended");
    expect(r.endedAt?.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("[P2-13] C-301 a removal's backdated removed_at is raised to now for any non-owner role", async () => {
    const { id } = await live();
    const before = Date.now() - 5_000;
    const res = await asNonOwner(
      "SELECT (id, removed_at), UPDATE (status, removed_at, removed_reason)",
      sql`UPDATE offers SET status = 'removed', removed_at = now() - interval '31 days',
            removed_reason = 'Breaks the rules' WHERE id = ${id}::uuid RETURNING removed_at`,
    );
    expect(res.error).toBeUndefined();
    expect(new Date(res.rows?.[0]?.removed_at as string).getTime()).toBeGreaterThanOrEqual(before);
  });

  it("[P2-13] C-301 once ended or removed, ended_at and removed_at are frozen for every role but the owner", async () => {
    const { t, id } = await live();
    await transaction(t.owner, (tx) => endOfferEarly(t.owner, { offerId: id, ip: IP }, tx, T));
    const moveEnd = await asNonOwner(
      "SELECT (id), UPDATE (ended_at)",
      sql`UPDATE offers SET ended_at = now() - interval '31 days' WHERE id = ${id}::uuid`,
    );
    expect(moveEnd.error).toMatch(/end time is fixed/);
    await db().execute(sql`
      UPDATE offers SET status = 'removed', removed_at = now(), removed_reason = 'Breaks the rules'
      WHERE id = ${id}::uuid`);
    const moveRemoval = await asNonOwner(
      "SELECT (id), UPDATE (removed_at)",
      sql`UPDATE offers SET removed_at = now() - interval '31 days' WHERE id = ${id}::uuid`,
    );
    expect(moveRemoval.error).toMatch(/end time is fixed/);
  });

  it("[P2-13] C-301 the worker can read offers but never write them (it bypasses RLS)", async () => {
    const [p] = await db().execute<{ sel: boolean; ins: boolean; upd: boolean; del: boolean }>(sql`
      SELECT has_table_privilege('moz_worker', 'public.offers', 'SELECT') AS sel,
             has_table_privilege('moz_worker', 'public.offers', 'INSERT') AS ins,
             has_any_column_privilege('moz_worker', 'public.offers', 'UPDATE') AS upd,
             has_table_privilege('moz_worker', 'public.offers', 'DELETE') AS del`);
    expect(p).toEqual({ sel: true, ins: false, upd: false, del: false });
    const { id } = await live();
    expect(
      await codeOf(() =>
        dbAs("system").execute(
          sql`UPDATE offers SET ended_at = now() - interval '31 days', status = 'ended' WHERE id = ${id}::uuid`,
        ),
      ),
    ).toBe("42501");
  });
});

describe("[P3-04] staff need the owner's permission (can_manage_offers)", () => {
  it("[P3-04] staff without it are FORBIDDEN on every offer action and RLS refuses their direct writes", async () => {
    const t = await team();
    const o = await create(t.owner, { bannerUploadId: await banner(t.owner) });
    const d = await create(t.owner, { publish: false });
    const s = t.staff;
    const calls: Record<string, () => Promise<unknown>> = {
      create: () => create(s, {}),
      update: () => edit(s, o.offerId, {}),
      publish: () => transaction(s, (tx) => publishOffer(s, { offerId: d.offerId, ip: IP }, tx, T)),
      endEarly: () =>
        transaction(s, (tx) => endOfferEarly(s, { offerId: o.offerId, ip: IP }, tx, T)),
      deleteDraft: () =>
        transaction(s, (tx) => deleteDraft(s, { offerId: d.offerId, ip: IP }, tx, T)),
      banner: () =>
        transaction(s, (tx) =>
          issueUpload(
            s,
            { shopId: t.shopId, purpose: "offer_banner", contentType: "image/png", size: 1000 },
            tx,
          ),
        ),
      "render a banner (step C)": () =>
        transaction(s, (tx) => renderBannerUpload(s, BANNER_SPEC.parse(RENDER_SPEC), tx)),
    };
    for (const [name, run] of Object.entries(calls))
      expect(await codeOf(run), name).toBe("FORBIDDEN");
    expect(
      await codeOf(() =>
        withScope(s, (q) =>
          q.insert(offers).values({
            shopId: t.shopId,
            kind: "shop",
            title: "x",
            description: "y",
            createdBy: s.userId,
          }),
        ),
      ),
    ).toBe("42501");
    const n = await withScope(s, (q) =>
      q
        .update(offers)
        .set({ title: "Changed" })
        .where(eq(offers.id, o.offerId))
        .returning({ id: offers.id }),
    );
    expect(n).toHaveLength(0);
    // They still read the shop's offers (the page is read-only for them).
    expect((await readOffer(s, o.offerId))?.id).toBe(o.offerId);
  });

  it("[P3-04] the owner's toggle is audited; with it staff create, publish, end and issue banners", async () => {
    const t = await team();
    await updateStaffMember(t.owner, {
      staffId: t.staffRowId,
      perAwardLimit: 200,
      canRevealPhone: false,
      canManageOffers: true,
      ip: IP,
    });
    const [a] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "staff.updated"), eq(auditLogs.entityId, t.staffRowId)));
    expect(a?.meta).toMatchObject({ offersPermission: { from: false, to: true } });

    const o = await create(t.staff, { bannerUploadId: await banner(t.staff) });
    expect((await row(o.offerId)).createdBy).toBe(t.staff.userId);
    await transaction(t.staff, (tx) =>
      endOfferEarly(t.staff, { offerId: o.offerId, ip: IP }, tx, T),
    );
    const issued = await transaction(t.staff, (tx) =>
      issueUpload(
        t.staff,
        { shopId: t.shopId, purpose: "offer_banner", contentType: "image/png", size: 1000 },
        tx,
      ),
    );
    expect(issued.uploadId).toBeTruthy();

    // Leaving it out keeps it; turning it off takes effect on the next call.
    await updateStaffMember(t.owner, {
      staffId: t.staffRowId,
      perAwardLimit: 150,
      canRevealPhone: false,
      ip: IP,
    });
    const [kept] = await db().select().from(shopStaff).where(eq(shopStaff.id, t.staffRowId));
    expect(kept?.canManageOffers).toBe(true);
    await updateStaffMember(t.owner, {
      staffId: t.staffRowId,
      perAwardLimit: 150,
      canRevealPhone: false,
      canManageOffers: false,
      ip: IP,
    });
    expect(await codeOf(() => create(t.staff, {}))).toBe("FORBIDDEN");
  });

  it("[P3-04] a role change or a re-activation turns the permission off again (0065 trigger)", async () => {
    const t = await team({ staffCanManage: true });
    await db()
      .update(shopStaff)
      .set({ role: "owner", perAwardLimit: null })
      .where(eq(shopStaff.id, t.staffRowId));
    await db()
      .update(shopStaff)
      .set({ role: "staff", perAwardLimit: 100 })
      .where(eq(shopStaff.id, t.staffRowId));
    let [r] = await db().select().from(shopStaff).where(eq(shopStaff.id, t.staffRowId));
    expect(r?.canManageOffers).toBe(false);
    await db()
      .update(shopStaff)
      .set({ canManageOffers: true })
      .where(eq(shopStaff.id, t.staffRowId));
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.id, t.staffRowId));
    await db().update(shopStaff).set({ active: true }).where(eq(shopStaff.id, t.staffRowId));
    [r] = await db().select().from(shopStaff).where(eq(shopStaff.id, t.staffRowId));
    expect(r?.canManageOffers).toBe(false);
  });

  it("[P3-04] a deactivated member with the permission is refused (the check reads active rows only)", async () => {
    const t = await team({ staffCanManage: true });
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.id, t.staffRowId));
    expect(await codeOf(() => create(t.staff, {}))).toBe("FORBIDDEN");
  });
});

describe("[P3-04] C-137: the plan wall (PRODUCT §15)", () => {
  // The plan check reads the effective status at the real clock, so these use it.
  const now = () => new Date();

  async function shopIn(status: "restricted" | "suspended" | "closed" | "grace") {
    const t = await team();
    const b = await banner(t.owner);
    const live = await create(
      t.owner,
      { bannerUploadId: b, endsAt: addLondonDays(now(), 5) },
      now(),
    );
    const draft = await create(
      t.owner,
      { publish: false, bannerUploadId: b, endsAt: addLondonDays(now(), 5) },
      now(),
    );
    if (status === "closed") {
      await db().execute(
        sql`UPDATE shops SET status = 'closed', closed_at = now() WHERE id = ${t.shopId}`,
      );
    } else {
      await setShopStatus(t.shopId, status);
    }
    return { t, b, live: live.offerId, draft: draft.offerId };
  }

  function actions(x: Awaited<ReturnType<typeof shopIn>>): Record<string, () => Promise<unknown>> {
    const { t, b } = x;
    const o = t.owner;
    return {
      "create shop offer (offer-create)": () =>
        create(o, { bannerUploadId: b, endsAt: addLondonDays(now(), 3) }, now()),
      "create Daily Drop (daily-drop)": () =>
        create(o, { kind: "daily_drop", bannerUploadId: b }, now()),
      "edit an offer": () =>
        edit(
          o,
          x.live,
          { bannerUploadId: b, endsAt: addLondonDays(now(), 5), title: "Changed" },
          now(),
        ),
      "publish a draft": () =>
        transaction(o, (tx) => publishOffer(o, { offerId: x.draft, ip: IP }, tx, now())),
      "delete a draft": () =>
        transaction(o, (tx) => deleteDraft(o, { offerId: x.draft, ip: IP }, tx, now())),
      "issue a banner upload": () =>
        transaction(o, (tx) =>
          issueUpload(
            o,
            { shopId: t.shopId, purpose: "offer_banner", contentType: "image/png", size: 1000 },
            tx,
          ),
        ),
      "render a banner (step C)": () =>
        transaction(o, (tx) => renderBannerUpload(o, BANNER_SPEC.parse(RENDER_SPEC), tx)),
    };
  }

  it.each(["restricted", "suspended", "closed"] as const)(
    "[P3-04] every offer write is refused with PLAN_RESTRICTED when %s; End early still works",
    async (status) => {
      const x = await shopIn(status);
      for (const [name, run] of Object.entries(actions(x))) {
        expect(await codeOf(run), name).toBe("PLAN_RESTRICTED");
      }
      await transaction(x.t.owner, (tx) =>
        endOfferEarly(x.t.owner, { offerId: x.live, ip: IP }, tx, now()),
      );
      expect((await row(x.live)).status).toBe("ended");
    },
  );

  it("[P3-04] in grace nothing is refused for the plan", async () => {
    const x = await shopIn("grace");
    for (const [name, run] of Object.entries(actions(x))) {
      expect(await codeOf(run), name).not.toBe("PLAN_RESTRICTED");
    }
  });
});

describe("[P3-04] the DB date helpers match src/lib/time", () => {
  it("[P3-04] offer_local_date and offer_local_date_end agree with dropDay/dropEndsAt around both clock changes", async () => {
    for (const iso of [
      "2027-03-27T23:59:59Z",
      "2027-03-28T00:59:59Z",
      "2027-03-28T01:00:00Z",
      "2027-10-30T23:00:00Z",
      "2027-10-31T00:59:59Z",
      "2027-10-31T01:00:00Z",
      "2027-10-31T23:59:59Z",
    ]) {
      const at = new Date(iso);
      const [r] = await db().execute<{ d: string; e: Date | string }>(
        sql`SELECT offer_local_date(${at.toISOString()}::timestamptz)::text AS d,
                   offer_local_date_end(${at.toISOString()}::timestamptz) AS e`,
      );
      expect(r?.d, iso).toBe(londonDate(at));
      expect(new Date(r?.e ?? 0).toISOString(), iso).toBe(dropEndsAt(at).toISOString());
    }
  });
});

describe("[P3-04] the Offers pages' reads (step D)", () => {
  it("[P3-04] the list: phases, banner pictures, Re-post of yesterday's Drop and today's Drop taken", async () => {
    const t = await team();
    const yesterday = await drop(t.owner, new Date("2027-02-09T18:00:00Z"));
    const draft = await create(t.owner, { publish: false });
    const before = await loadOffersPage(t.owner, T);
    expect(before.canManage).toBe(true);
    expect(before.dropTakenToday).toBe(false);
    expect(before.repost?.id).toBe(yesterday.offerId);
    const byId = new Map(before.offers.map((o) => [o.id, o]));
    expect(byId.get(draft.offerId)?.phase).toBe("draft");
    expect(byId.get(yesterday.offerId)?.phase).toBe("ended");
    expect(byId.get(yesterday.offerId)?.banner?.url).toMatch(/b\.webp$/);
    expect(byId.get(yesterday.offerId)?.endsAt).toBe(
      dropEndsAt(new Date("2027-02-09T18:00:00Z")).toISOString(),
    );

    await drop(t.owner, T);
    const after = await loadOffersPage(t.owner, T);
    expect(after.dropTakenToday).toBe(true);
    expect(after.repost).toBeNull();
  });

  it("[P3-04] staff read the list; they may change offers only with the owner's permission", async () => {
    const without = await team();
    expect((await loadOffersPage(without.staff, T)).canManage).toBe(false);
    expect((await loadOfferEditor(without.staff, null, T)).canManage).toBe(false);
    const allowed = await team({ staffCanManage: true });
    expect((await loadOffersPage(allowed.staff, T)).canManage).toBe(true);
  });

  it("[P3-04] one offer: a rendered banner reopens with its spec; another shop's id is not found", async () => {
    const t = await team();
    const bannerId = await banner(t.owner);
    await db().update(uploads).set({ renderSpec: RENDER_SPEC }).where(eq(uploads.id, bannerId));
    const made = await create(t.owner, { bannerUploadId: bannerId });
    const editor = await loadOfferEditor(t.owner, made.offerId, T);
    expect(editor.offer?.phase).toBe("running");
    expect(editor.offer?.banner?.spec).toEqual(BANNER_SPEC.parse(RENDER_SPEC));
    expect(editor.shop.name.length).toBeGreaterThan(0);
    const other = await team();
    expect((await loadOfferEditor(other.owner, made.offerId, T)).offer).toBeNull();
  });
});
