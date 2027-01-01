import { randomInt } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decisionsByListing } from "@/features/moderation/view";
import { londonDay } from "@/lib/format-date";
import { newId } from "@/lib/id";
import { type ListingInput, listingEditInput, listingInput } from "@/lib/marketplace/listing";
import { reportInput } from "@/lib/moderation/input";
import { REPORT_ACKNOWLEDGEMENT } from "@/lib/moderation/notices";
import { REPORT_REVIEW_HOURS } from "@/lib/moderation/policy";
import {
  type AdminScope,
  type CustomerScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  customerProfiles,
  feedback,
  listingPhotos,
  listings,
  marketplaceSuspensions,
  moderationActions,
  moderationAppeals,
  moderationItems,
  moderationReports,
  moderationSnapshots,
  notifications,
  offerClaims,
  offers,
  outbox,
  privateOffers,
  sellerStrikes,
  uploads,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { type AppError, isAppError } from "@/server/errors";
import { sendModerationNotices } from "@/server/jobs/moderation-notice";
import { transaction } from "@/server/repos/_base";
import { withScope } from "@/server/repos/_base";
import { purgeBatch } from "@/server/repos/retention";
import { limiterRedis } from "@/server/security/rate-limit";
import { loadSellStanding } from "@/server/services/listing-own";
import {
  createListing,
  editListing,
  LISTING_ERRORS,
  renewListing,
  setListingPhoneHidden,
} from "@/server/services/listings";
import {
  appealDecision,
  decideAppeal,
  decideItem,
  MODERATION_MESSAGES,
  openOnSight,
  reportContent,
} from "@/server/services/moderation";
import { MODERATION_LIMITS } from "@/server/services/moderation-limits";
import { loadOwnAction, loadOwnModeration } from "@/server/services/moderation-own";
import { removeOffer } from "@/server/services/offer-claims";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * [P4-04] step D (plan docs/phases/P4-04-plan.md §4–§7, D1–D12; C-212, C-218): the moderation services against the
 * real database (moz_app under each scope, the 0129 definers and walls) and the real Redis allowances. The matcher on
 * create and edit; reports and their acknowledgement; decisions with their audit row, public-copy and notice jobs;
 * the notice job's rows; appeals; removal on sight; suspension in the listing service; retention. The database's own
 * walls (strikes under concurrency, append-only actions, erasure) are in moderation-db.test.ts.
 */

const DAY = 86_400_000;
const PASS = async () => ({ ok: true as const });
const deps = { ip: "local", verify: PASS };
const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const sellerCode = () =>
  Array.from({ length: 12 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");

type Seller = { id: string; scope: CustomerScope; code: string };

/** An 18+ customer with a seller record; `posted` listings already posted (3 = past pre-moderation). */
async function seller(posted = 3): Promise<Seller> {
  const u = await makeUser({ password: null });
  await makeCustomerProfile(u.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
  const code = sellerCode();
  await db().execute(
    sql`INSERT INTO marketplace_sellers (user_id, seller_code, listings_posted) VALUES (${u.id}, ${code}, ${posted})`,
  );
  return { id: u.id, scope: mintCustomerScope({ userId: u.id }), code };
}

async function customer(): Promise<CustomerScope> {
  const u = await makeUser({ password: null });
  await makeCustomerProfile(u.id);
  return mintCustomerScope({ userId: u.id });
}

async function moderator(role: AdminScope["role"] = "moderator"): Promise<AdminScope> {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return mintAdminScope({ userId: u.id, role });
}

const form = (over: Record<string, unknown> = {}): ListingInput =>
  listingInput.parse({
    title: "Road bike, 54 cm",
    description: "Barely used. Collection only.",
    pricePence: 12_000,
    category: "sports",
    area: "Leeds",
    sellerType: "private",
    phone: "07911 123456",
    photoIds: [],
    rulesAccepted: true,
    ...over,
  });

const editForm = (listingId: string, version: number, over: Record<string, unknown> = {}) =>
  listingEditInput.parse({
    title: "Road bike, 54 cm",
    description: "Barely used. Collection only.",
    pricePence: 12_000,
    category: "sports",
    area: "Leeds",
    sellerType: "private",
    photoIds: [],
    rulesAccepted: true,
    listingId,
    version,
    ...over,
  });

async function refusal(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

const listingRow = async (id: string) =>
  (await db().select().from(listings).where(eq(listings.id, id)))[0]!;
const openItem = async (kind: "listing" | "seller" | "offer" | "feedback", targetId: string) =>
  (
    await db()
      .select()
      .from(moderationItems)
      .where(
        sql`${moderationItems.kind} = ${kind} AND ${moderationItems.targetId} = ${targetId}
            AND ${moderationItems.status} = 'open'`,
      )
  )[0];
const inbox = (userId: string, type: string) =>
  db()
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.type, type)));
const outboxRows = (queue: string, jobName: string, match: string) =>
  db()
    .select({ payload: outbox.payload })
    .from(outbox)
    .where(
      and(
        eq(outbox.queue, queue),
        eq(outbox.jobName, jobName),
        sql`${outbox.payload}::text LIKE ${`%${match}%`}`,
      ),
    );

/** A listing report as the action sends it (parsed by the action's schema: details trimmed, empty → none). */
const reportListing = (scope: CustomerScope, listingId: string, details?: string) =>
  reportContent(
    scope,
    reportInput.parse({
      kind: "listing",
      targetId: listingId,
      reason: "scam",
      details,
      turnstileToken: "t",
    }),
    deps,
  );

/** The decision as the admin action runs it: one transaction, the after-commit work collected. */
async function decide(
  scope: AdminScope,
  input: {
    itemId: string;
    action: "approve" | "remove" | "warn" | "suspend" | "dismiss";
    reason?: string | null;
    version?: number;
  },
) {
  const after: (() => unknown)[] = [];
  const bumpFeed = vi.fn(async () => {});
  const out = await transaction(scope, (tx) =>
    decideItem(
      scope,
      {
        itemId: input.itemId,
        action: input.action,
        reason: input.reason ?? null,
        expectedVersion: input.version ?? 1,
      },
      { tx, ip: "local", afterCommit: (fn) => after.push(fn), bumpFeed },
    ),
  );
  for (const fn of after) await fn();
  return { ...out, bumped: bumpFeed.mock.calls.length > 0 };
}

async function decideAppealAs(
  scope: AdminScope,
  appealId: string,
  grant: boolean,
  reason: string | null = null,
) {
  const after: (() => unknown)[] = [];
  const out = await transaction(scope, (tx) =>
    decideAppeal(
      scope,
      { appealId, grant, reason },
      { tx, ip: "local", afterCommit: (fn) => after.push(fn), bumpFeed: async () => {} },
    ),
  );
  return out;
}

/** A live listing of `s`, reported by a fresh customer: the open item and the reporter. */
async function reported(s: Seller) {
  const made = await createListing(s.scope, form());
  expect(made.status).toBe("active");
  const reporter = await customer();
  await reportListing(reporter, made.listingId);
  const item = await openItem("listing", made.listingId);
  return { listingId: made.listingId, itemId: item!.id, reporter };
}

const reportKeys = (userId: string, now = new Date()) => ({
  hour: `${env().REDIS_KEY_PREFIX}reports-hour:${now.toISOString().slice(0, 13)}:${userId}`,
  day: `${env().REDIS_KEY_PREFIX}reports-day:${londonDay(now)}:${userId}`,
});
const counted = async (key: string) => Number((await limiterRedis().get(key)) ?? "0");

afterEach(() => {
  vi.restoreAllMocks();
});

describe("[P4-04] listings: the keyword matcher on create and on every edit of the text (C-212a/b)", () => {
  it("a create whose text hits a term (v4pe) is held for review with the term; the 4th clean listing goes live", async () => {
    const s = await seller(3);
    const held = await createListing(s.scope, form({ title: "V4PE starter kit" }));
    expect(held.status).toBe("pending_review");
    const item = await openItem("listing", held.listingId);
    expect(item).toMatchObject({ source: "keyword", subjectUserId: s.id });
    expect(item!.matchedTerms).toContain("vape");
    // The terms are the moderators': the row holds them, the seller's answer never names them.
    expect(JSON.stringify(held)).not.toContain("vape");
    expect((await listingRow(held.listingId)).heldTerms).toContain("vape");

    const clean = await createListing(s.scope, form());
    expect(clean.status).toBe("active");
    expect(await openItem("listing", clean.listingId)).toBeUndefined();
  });

  it("a new seller's first listing waits as new_seller; an email added to a live one holds it; a price-only edit isn't checked again", async () => {
    const fresh = await seller(0);
    const first = await createListing(fresh.scope, form());
    expect(first.status).toBe("pending_review");
    expect(await openItem("listing", first.listingId)).toMatchObject({ source: "new_seller" });

    const s = await seller(3);
    const live = await createListing(s.scope, form());
    const edited = await editListing(
      s.scope,
      editForm(live.listingId, live.version, {
        description: "Mail me at sam dot jones at gmail dot com",
      }),
    );
    expect(edited.status).toBe("pending_review");
    const item = await openItem("listing", live.listingId);
    expect(item!.matchedTerms).toContain("contact:email");

    // The moderator approves the text; a later price change leaves it live (the text didn't change).
    await decide(await moderator(), { itemId: item!.id, action: "approve" });
    const approved = await listingRow(live.listingId);
    expect(approved).toMatchObject({ status: "active", heldTerms: null });
    const priced = await editListing(
      s.scope,
      editForm(live.listingId, approved.version, {
        description: "Mail me at sam dot jones at gmail dot com",
        pricePence: 9_000,
      }),
    );
    expect(priced.status).toBe("active");
  });

  it("an edit while under review is reviewed on its new text: a decision on the old version is refused as changed", async () => {
    const s = await seller(3);
    const held = await createListing(s.scope, form({ title: "Vape pen" }));
    const item = await openItem("listing", held.listingId);
    await editListing(
      s.scope,
      editForm(held.listingId, held.version, { title: "Vape pen, sealed" }),
    );
    const m = await moderator();
    const stale = await refusal(() =>
      decide(m, { itemId: item!.id, action: "approve", version: 1 }),
    );
    expect(stale).toMatchObject({ code: "CONFLICT", message: MODERATION_MESSAGES.changed });
    const fresh = await openItem("listing", held.listingId);
    expect(fresh!.version).toBe(2);
    await decide(m, {
      itemId: item!.id,
      action: "remove",
      reason: "Vapes are prohibited",
      version: 2,
    });
    expect((await listingRow(held.listingId)).status).toBe("removed");
  });
});

describe("[P4-04] reports: acknowledged at once, one per reporter and target (§5, D6, D7, D10)", () => {
  it("a report is acknowledged on screen and in the inbox in the same transaction; a repeat answers the same, writes nothing and isn't counted", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    const reporter = await customer();
    const keys = reportKeys(reporter.userId);

    const first = await reportListing(
      reporter,
      made.listingId,
      "  Asked me to pay by bank transfer first  ",
    );
    expect(first).toEqual({ acknowledged: REPORT_ACKNOWLEDGEMENT, repeat: false });
    expect(REPORT_ACKNOWLEDGEMENT).toContain(`${String(REPORT_REVIEW_HOURS)} hours`);
    const rows = await inbox(reporter.userId, "report_received");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ category: "transactional", shopId: null });
    const [report] = await db()
      .select()
      .from(moderationReports)
      .where(eq(moderationReports.reporterId, reporter.userId));
    expect(report).toMatchObject({
      details: "Asked me to pay by bank transfer first",
      reason: "scam",
    });
    expect(rows[0]!.payload).toEqual({ reportId: report!.id, kind: "listing" });
    expect(await counted(keys.hour)).toBe(1);
    expect(await counted(keys.day)).toBe(1);

    const again = await reportListing(reporter, made.listingId);
    expect(again).toEqual({ acknowledged: REPORT_ACKNOWLEDGEMENT, repeat: true });
    expect(await inbox(reporter.userId, "report_received")).toHaveLength(1);
    expect(await counted(keys.hour)).toBe(1);
    expect(await counted(keys.day)).toBe(1);
    // The item's SLA runs REPORT_REVIEW_HOURS (48) from the report (SQL writes it as a literal: a change of the
    // constant alone fails here, FOLLOWUPS P4-A close C5), in UTC (a clock change in between moves nothing).
    const item = await openItem("listing", made.listingId);
    expect(item!.slaDueAt.getTime() - item!.openedAt.getTime()).toBe(
      REPORT_REVIEW_HOURS * 3_600_000,
    );
  });

  it("own listing, a removed listing, an ended one and a failed security check are refused; nothing is written, no place is kept", async () => {
    const s = await seller();
    const own = await createListing(s.scope, form());
    expect(await refusal(() => reportListing(s.scope, own.listingId))).toMatchObject({
      code: "FORBIDDEN",
      message: MODERATION_MESSAGES.own,
    });
    const { listingId, itemId } = await reported(await seller());
    await decide(await moderator(), { itemId, action: "remove", reason: "Scam listing" });
    const late = await customer();
    expect(await refusal(() => reportListing(late, listingId))).toMatchObject({
      code: "CONFLICT",
      message: MODERATION_MESSAGES.gone,
    });
    const ended = await createListing(s.scope, form());
    await db()
      .update(listings)
      .set({ status: "sold", endedAt: new Date() })
      .where(eq(listings.id, ended.listingId));
    expect(await refusal(() => reportListing(late, ended.listingId))).toMatchObject({
      code: "CONFLICT",
      message: MODERATION_MESSAGES.listingEnded,
    });
    const bot = await refusal(() =>
      reportContent(
        late,
        {
          kind: "listing",
          targetId: own.listingId,
          reason: "scam",
          details: null,
          turnstileToken: "bad",
        },
        {
          ip: "local",
          verify: async () => ({ ok: false as const, reason: "invalid-input-response" }),
        },
      ),
    );
    expect(bot).toMatchObject({ code: "VALIDATION" });
    expect(bot.fieldErrors).toHaveProperty("turnstileToken");
    expect(await inbox(late.userId, "report_received")).toHaveLength(0);
    expect(await counted(reportKeys(late.userId).day)).toBe(0);
    // Cloudflare down: try again later, nothing counted.
    const down = await refusal(() =>
      reportContent(
        late,
        {
          kind: "listing",
          targetId: own.listingId,
          reason: "scam",
          details: null,
          turnstileToken: "t",
        },
        { ip: "local", verify: async () => ({ ok: false as const, reason: "http-503" }) },
      ),
    );
    expect(down.code).toBe("UNAVAILABLE");
  });

  it("the 11th report in an hour and the 31st in a UK day are refused before anything is written", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    const reporter = await customer();
    const keys = reportKeys(reporter.userId);
    await limiterRedis().set(keys.hour, String(MODERATION_LIMITS.reportsPerHour), "EX", 3_600);
    expect(await refusal(() => reportListing(reporter, made.listingId))).toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(await counted(keys.day)).toBe(0);
    await limiterRedis().del(keys.hour);
    await limiterRedis().set(keys.day, String(MODERATION_LIMITS.reportsPerDay), "EX", 3_600);
    expect(await refusal(() => reportListing(reporter, made.listingId))).toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(await counted(keys.hour)).toBe(0);
    expect(
      await db()
        .select()
        .from(moderationReports)
        .where(eq(moderationReports.reporterId, reporter.userId)),
    ).toHaveLength(0);
  });

  it("a seller is reported by public code; a shop team reports its own shop's feedback, acknowledged under that shop", async () => {
    const s = await seller();
    await createListing(s.scope, form());
    const reporter = await customer();
    const answer = await reportContent(
      reporter,
      {
        kind: "seller",
        sellerCode: s.code,
        reason: "harassment",
        details: null,
        turnstileToken: "t",
      },
      deps,
    );
    expect(answer.repeat).toBe(false);
    expect(await openItem("seller", s.id)).toMatchObject({ source: "report", subjectUserId: s.id });

    const shop = await makeShop();
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    const author = await makeUser();
    const m = await makeMembership(author.id, shop.id);
    const [fb] = await db()
      .insert(feedback)
      .values({
        shopId: shop.id,
        membershipId: m.id,
        stars: 1,
        note: "Abusive words",
        idempotencyKey: newId(),
      })
      .returning();
    const team = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    await reportContent(
      team,
      {
        kind: "feedback",
        targetId: fb!.id,
        shopId: shop.id,
        reason: "abusive",
        details: null,
        turnstileToken: "t",
      },
      deps,
    );
    const ack = await inbox(owner.id, "report_received");
    expect(ack).toHaveLength(1);
    expect(ack[0]!.shopId).toBe(shop.id);
    // A team can't report through another shop's scope, nor a customer feedback.
    const other = await makeShop();
    expect(
      await refusal(() =>
        reportContent(
          team,
          {
            kind: "feedback",
            targetId: fb!.id,
            shopId: other.id,
            reason: "abusive",
            details: null,
            turnstileToken: "t",
          },
          deps,
        ),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await refusal(() =>
        reportContent(
          reporter,
          {
            kind: "feedback",
            targetId: fb!.id,
            shopId: shop.id,
            reason: "abusive",
            details: null,
            turnstileToken: "t",
          },
          deps,
        ),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("[P4-04] decisions: audit, public copies, notices (§4.2, §6, §7)", () => {
  it("remove: the listing is removed with a snapshot, audited with actor, action, target and reason; the job tells the reporter and the seller once", async () => {
    const s = await seller();
    const { listingId, itemId, reporter } = await reported(s);
    const m = await moderator();
    const out = await decide(m, { itemId, action: "remove", reason: "Counterfeit goods" });
    expect(out.bumped).toBe(true);
    expect((await listingRow(listingId)).status).toBe("removed");
    expect(
      await db()
        .select()
        .from(moderationSnapshots)
        .where(eq(moderationSnapshots.listingId, listingId)),
    ).toHaveLength(1);
    const [row] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "moderation.decide"), eq(auditLogs.entityId, itemId)));
    expect(row).toMatchObject({
      actorId: m.userId,
      actorRole: "admin:moderator",
      entity: "moderation_item",
    });
    expect(row!.meta).toMatchObject({
      action: "remove",
      kind: "listing",
      targetId: listingId,
      reason: "Counterfeit goods",
    });
    expect(await outboxRows("notifications", "moderation-notice", out.actionId)).toHaveLength(1);

    // The job, as the deciding moderator (twice: a retry writes nothing new).
    expect(await sendModerationNotices(m, { actionId: out.actionId })).toEqual({ notified: 2 });
    await sendModerationNotices(m, { actionId: out.actionId });
    const told = await inbox(reporter.userId, "report_decided");
    expect(told).toHaveLength(1);
    expect(told[0]!.payload).toMatchObject({ kind: "listing", outcome: "removed" });
    const notice = await inbox(s.id, "moderation_notice");
    expect(notice).toHaveLength(1);
    expect(notice[0]!.payload).toEqual({
      actionId: out.actionId,
      action: "remove",
      kind: "listing",
      suspended: false,
    });
    // The seller's notice never names who reported, nor the moderator.
    expect(JSON.stringify(notice[0]!.payload)).not.toContain(reporter.userId);
    expect(JSON.stringify(notice[0]!.payload)).not.toContain(m.userId);
    // Another moderator can't send this decision's notices.
    await expect(
      sendModerationNotices(await moderator(), { actionId: out.actionId }),
    ).rejects.toThrow(/not the moderator/);
  });

  it("an erased reporter gets no notice; the report is kept without them", async () => {
    const s = await seller();
    const { itemId, reporter } = await reported(s);
    await db()
      .update(customerProfiles)
      .set({ erasedAt: new Date() })
      .where(eq(customerProfiles.userId, reporter.userId));
    const m = await moderator();
    const out = await decide(m, { itemId, action: "dismiss" });
    expect(await sendModerationNotices(m, { actionId: out.actionId })).toEqual({ notified: 0 });
    const kept = await db()
      .select()
      .from(moderationReports)
      .where(eq(moderationReports.itemId, itemId));
    expect(kept).toHaveLength(1);
    expect(kept[0]!.reporterId).toBeNull();
    expect(kept[0]!.status).toBe("dismissed");
  });

  it("a second decision on a decided item is told it's already decided; a moderator who reported an offer can't decide it", async () => {
    const s = await seller();
    const { itemId } = await reported(s);
    const [a, b] = [await moderator(), await moderator("owner")];
    await decide(a, { itemId, action: "dismiss" });
    expect(
      await refusal(() => decide(b, { itemId, action: "remove", reason: "Too late" })),
    ).toMatchObject({
      code: "CONFLICT",
      message: MODERATION_MESSAGES.alreadyDecided,
    });

    // A moderator's own account reports an offer as a customer, then can't decide it; another moderator removes it.
    const shop = await makeShop();
    const offerId = await makeOffer(shop.id);
    const owner = await makeUser();
    await makeStaff(shop.id, owner.id, "owner");
    await reportContent(
      mintCustomerScope({ userId: a.userId }),
      {
        kind: "offer",
        targetId: offerId,
        reason: "misleading",
        details: null,
        turnstileToken: "t",
      },
      deps,
    );
    const offerItem = await openItem("offer", offerId);
    expect(
      await refusal(() =>
        decide(a, { itemId: offerItem!.id, action: "remove", reason: "Misleading offer terms" }),
      ),
    ).toMatchObject({
      code: "FORBIDDEN",
      message: MODERATION_MESSAGES.reporter,
    });
    await decide(b, { itemId: offerItem!.id, action: "remove", reason: "Misleading offer terms" });
    const [offer] = await db().select().from(offers).where(eq(offers.id, offerId));
    expect(offer!.status).toBe("removed");
    expect(await inbox(owner.id, "offer_removed")).toHaveLength(1);
  });

  it("suspend: the seller can't create, edit or renew but may hide the number; their photos' public copies are re-synced", async () => {
    const s = await seller();
    const { listingId, itemId } = await reported(s);
    const photo = newId();
    await db()
      .insert(uploads)
      .values({
        id: photo,
        shopId: null,
        ownerUserId: s.id,
        requestedBy: s.id,
        purpose: "listing",
        contentType: "image/jpeg",
        size: 1000,
        status: "ready",
        expiresAt: new Date(Date.now() + 5 * 60_000),
        submittedAt: new Date(),
        etag: "etag",
        processedAt: new Date(),
        attachedAt: new Date(),
        variants: [
          { format: "webp", width: 640, height: 480, key: `listing-photos/${photo}/x-640.webp` },
        ],
      });
    await db().insert(listingPhotos).values({ listingId, uploadId: photo, position: 0 });
    const m = await moderator();
    const out = await decide(m, { itemId, action: "suspend", reason: "Repeated scams" });
    expect(out.suspended).toBe(true);
    expect(
      await db()
        .select()
        .from(marketplaceSuspensions)
        .where(eq(marketplaceSuspensions.userId, s.id)),
    ).toHaveLength(1);
    expect(await outboxRows("images", "listing-photos", photo)).not.toHaveLength(0);

    expect(await refusal(() => createListing(s.scope, form()))).toMatchObject({
      code: "FORBIDDEN",
      message: LISTING_ERRORS.suspended,
    });
    const current = await listingRow(listingId);
    expect(
      await refusal(() =>
        editListing(s.scope, editForm(listingId, current.version, { title: "New title" })),
      ),
    ).toMatchObject({
      code: "FORBIDDEN",
      message: LISTING_ERRORS.suspended,
    });
    expect(await refusal(() => renewListing(s.scope, listingId))).toMatchObject({
      code: "FORBIDDEN",
    });
    const hidden = await setListingPhoneHidden(s.scope, { listingId, hidden: true });
    expect(hidden.phoneHidden).toBe(true);

    await sendModerationNotices(m, { actionId: out.actionId });
    const [notice] = await inbox(s.id, "moderation_notice");
    expect(notice!.payload).toMatchObject({ action: "suspend", suspended: true });
  });
});

describe("[P4-04] the seller's own record (step E: My listings, the appeal page, the suspension notice)", () => {
  it("a removal and a suspension read back with reason and appeal state, never the moderator; another customer reads none of it", async () => {
    const s = await seller();
    const removed = await reported(s);
    const m = await moderator();
    const removal = await decide(m, {
      itemId: removed.itemId,
      action: "remove",
      reason: "Counterfeit goods",
    });
    expect(await loadSellStanding(s.scope)).toMatchObject({ suspension: null });

    const own = await loadOwnModeration(s.scope);
    expect(own.suspension).toBeNull();
    expect(own.actions).toEqual([
      {
        actionId: removal.actionId,
        itemKind: "listing",
        targetId: removed.listingId,
        action: "remove",
        reason: "Counterfeit goods",
        createdAt: expect.any(String) as string,
        appealStatus: null,
        appealUntil: expect.any(String) as string,
        appealReason: null,
      },
    ]);
    const until = Date.parse(own.actions[0]?.appealUntil ?? "");
    const at = Date.parse(own.actions[0]?.createdAt ?? "");
    expect(until - at).toBe(30 * DAY);
    expect(JSON.stringify(own)).not.toContain(m.userId);
    expect(decisionsByListing(own.actions).get(removed.listingId)?.actionId).toBe(removal.actionId);

    await appealDecision(s.scope, { actionId: removal.actionId, text: "It is genuine." });
    expect((await loadOwnAction(s.scope, removal.actionId))?.appealStatus).toBe("open");

    const second = await reported(s);
    const suspension = await decide(m, {
      itemId: second.itemId,
      action: "suspend",
      reason: "Repeated counterfeits",
    });
    expect(await loadSellStanding(s.scope)).toMatchObject({
      suspension: { actionId: suspension.actionId },
    });
    expect((await loadOwnModeration(s.scope)).suspension).toMatchObject({
      actionId: suspension.actionId,
      automatic: false,
    });

    // Another customer: none of it, by list or by id.
    const other = await customer();
    expect(await loadOwnModeration(other)).toEqual({ actions: [], suspension: null });
    expect(await loadOwnAction(other, removal.actionId)).toBeNull();
  });
});

describe("[P4-04] appeals (§4.3, D4, D5, D10)", () => {
  it("the seller appeals once; the moderator who acted can't decide it while another exists; a different one grants: strike gone, listing live, notice", async () => {
    const s = await seller();
    const { listingId, itemId } = await reported(s);
    const [actor, other] = [await moderator(), await moderator()];
    const removed = await decide(actor, { itemId, action: "remove", reason: "Looks like a scam" });

    const { appealId } = await appealDecision(s.scope, {
      actionId: removed.actionId,
      text: "It's genuine, I have the receipt.",
    });
    expect(
      await refusal(() => appealDecision(s.scope, { actionId: removed.actionId, text: "Again" })),
    ).toMatchObject({
      code: "CONFLICT",
      message: MODERATION_MESSAGES.appealRepeat,
    });
    // Nobody else can appeal it.
    const stranger = await customer();
    expect(
      await refusal(() => appealDecision(stranger, { actionId: removed.actionId, text: "Me too" })),
    ).toMatchObject({
      code: "NOT_FOUND",
    });

    expect(await refusal(() => decideAppealAs(actor, appealId, true))).toMatchObject({
      code: "FORBIDDEN",
      message: MODERATION_MESSAGES.appealOwn,
    });
    const out = await decideAppealAs(other, appealId, true);
    expect(out).toMatchObject({ restored: true });
    expect((await listingRow(listingId)).status).toBe("active");
    const strikes = await db().select().from(sellerStrikes).where(eq(sellerStrikes.userId, s.id));
    expect(strikes).toHaveLength(1);
    expect(strikes[0]!.revokedAt).not.toBeNull();
    const [row] = await db()
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, "moderation.appeal_decide"), eq(auditLogs.entityId, appealId)),
      );
    expect(row).toMatchObject({ actorId: other.userId, entity: "moderation_appeal" });
    expect(row!.meta).toMatchObject({ granted: true, appealedAction: "remove", restored: true });

    await sendModerationNotices(other, {
      actionId: out.actionId,
      appeal: { appealId, restored: true },
    });
    const [notice] = await inbox(s.id, "appeal_decided");
    expect(notice!.payload).toEqual({
      appealId,
      actionId: removed.actionId,
      granted: true,
      restored: true,
    });
    const [appeal] = await db()
      .select()
      .from(moderationAppeals)
      .where(eq(moderationAppeals.id, appealId));
    expect(appeal!.status).toBe("granted");
  });

  it("[P4-10] a grant that leaves the listing down at the 3-live-listings limit says so in the notice; a refusal points to the reason (FOLLOWUPS L336, L349)", async () => {
    const s = await seller();
    const { itemId } = await reported(s);
    const [actor, other] = [await moderator(), await moderator()];
    const removed = await decide(actor, { itemId, action: "remove", reason: "Looks like a scam" });
    for (let i = 0; i < 3; i++)
      expect((await createListing(s.scope, form())).status).toBe("active");
    const { appealId } = await appealDecision(s.scope, {
      actionId: removed.actionId,
      text: "It's genuine, I have the receipt.",
    });
    const out = await decideAppealAs(other, appealId, true);
    expect(out).toMatchObject({ restored: false });
    await sendModerationNotices(other, {
      actionId: out.actionId,
      appeal: { appealId, restored: false },
    });
    const [notice] = await inbox(s.id, "appeal_decided");
    expect(notice!.payload).toEqual({
      appealId,
      actionId: removed.actionId,
      granted: true,
      restored: false,
      atLimit: true,
    });

    // A refusal (and a grant of a warning, with no listing to bring back) carries no limit flag.
    const t = await seller();
    const warned = await decide(actor, {
      itemId: (await reported(t)).itemId,
      action: "warn",
      reason: "Misleading photos",
    });
    const refused = await appealDecision(t.scope, { actionId: warned.actionId, text: "Please" });
    const no = await decideAppealAs(other, refused.appealId, false, "The photos were misleading");
    await sendModerationNotices(other, {
      actionId: no.actionId,
      appeal: { appealId: refused.appealId, restored: false },
    });
    const [denied] = await inbox(t.id, "appeal_decided");
    expect(denied!.payload).toEqual({
      appealId: refused.appealId,
      actionId: warned.actionId,
      granted: false,
      restored: false,
    });
  });

  it("a denial needs a reason; 3 appeals a UK day, then refused", async () => {
    const s = await seller();
    const { itemId } = await reported(s);
    const m = await moderator();
    const warned = await decide(m, { itemId, action: "warn", reason: "Misleading photos" });
    const key = `${env().REDIS_KEY_PREFIX}appeals-day:${londonDay(new Date())}:${s.id}`;
    await limiterRedis().set(key, String(MODERATION_LIMITS.appealsPerDay), "EX", 3_600);
    expect(
      await refusal(() =>
        appealDecision(s.scope, { actionId: warned.actionId, text: "Please review" }),
      ),
    ).toMatchObject({
      code: "RATE_LIMITED",
    });
    await limiterRedis().del(key);
    const { appealId } = await appealDecision(s.scope, {
      actionId: warned.actionId,
      text: "Please review",
    });
    await expect(decideAppealAs(await moderator(), appealId, false, null)).rejects.toThrow();
    const denied = await decideAppealAs(
      await moderator(),
      appealId,
      false,
      "The photos were misleading",
    );
    expect(denied).toMatchObject({ restored: false, lifted: false });
  });
});

describe("[P4-04] removal on sight (D11)", () => {
  it("a moderator opens a listing or a seller without a report (audited); again gives the same item; a removed listing is refused", async () => {
    const s = await seller();
    const made = await createListing(s.scope, form());
    const m = await moderator();
    const opened = await transaction(m, (tx) =>
      openOnSight(m, { kind: "listing", listingId: made.listingId }, { tx, ip: "local" }),
    );
    expect(opened.existing).toBe(false);
    expect(await openItem("listing", made.listingId)).toMatchObject({
      id: opened.itemId,
      source: "on_sight",
    });
    const again = await transaction(m, (tx) =>
      openOnSight(m, { kind: "listing", listingId: made.listingId }, { tx, ip: "local" }),
    );
    expect(again).toEqual({ itemId: opened.itemId, existing: true });
    const audits = await db()
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "moderation.on_sight_open"),
          eq(auditLogs.entityId, opened.itemId),
        ),
      );
    expect(audits).toHaveLength(1);

    const seller2 = await transaction(m, (tx) =>
      openOnSight(m, { kind: "seller", sellerCode: s.code }, { tx, ip: "local" }),
    );
    expect(await openItem("seller", s.id)).toMatchObject({
      id: seller2.itemId,
      source: "on_sight",
    });

    await decide(m, { itemId: opened.itemId, action: "remove", reason: "Illegal item" });
    expect(
      await refusal(() =>
        transaction(m, (tx) =>
          openOnSight(m, { kind: "listing", listingId: made.listingId }, { tx, ip: "local" }),
        ),
      ),
    ).toMatchObject({ code: "CONFLICT", message: MODERATION_MESSAGES.onSightGone });
    expect(
      await refusal(() =>
        transaction(m, (tx) =>
          openOnSight(m, { kind: "listing", listingId: newId() }, { tx, ip: "local" }),
        ),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
    // Support can't.
    const support = mintAdminScope({ userId: (await makeUser()).id, role: "support" });
    expect(
      await refusal(() =>
        transaction(support, (tx) =>
          openOnSight(support, { kind: "seller", sellerCode: s.code }, { tx, ip: "local" }),
        ),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("[P4-04] retention (D9)", () => {
  it("the purge removes decided items 2 years on with their actions; open ones and those holding a suspension stay; snapshots go 2 years after removal", async () => {
    const s = await seller();
    const old = new Date(Date.now() - 2 * 365 * DAY - 2 * DAY);
    const recent = new Date(Date.now() - 365 * DAY);
    const item = async (decidedAt: Date | null) => {
      const id = newId();
      await db()
        .insert(moderationItems)
        .values({
          id,
          kind: "seller",
          targetId: s.id,
          subjectUserId: s.id,
          source: "report",
          status: decidedAt ? "decided" : "open",
          openedAt: decidedAt ?? new Date(),
          slaDueAt: new Date(),
          decidedAt,
        });
      const actionId = newId();
      if (decidedAt)
        await db().insert(moderationActions).values({
          id: actionId,
          itemId: id,
          action: "warn",
          reason: "Old warning",
          createdAt: decidedAt,
        });
      return { id, actionId };
    };
    const gone = await item(old);
    const young = await item(recent);
    const open = await item(null);
    const holding = await item(old);
    await db()
      .insert(marketplaceSuspensions)
      .values({ userId: s.id, actionId: holding.actionId, automatic: false });
    // [P5-14] The two years run from the last thing that happened to it, and never out under an open appeal.
    const openAppeal = await item(old);
    const lateAppeal = await item(old);
    const oldAppeal = await item(old);
    const laterAction = await item(old);
    await db()
      .insert(moderationAppeals)
      .values([
        { actionId: openAppeal.actionId, sellerId: s.id, text: "Not decided yet", createdAt: old },
        {
          actionId: lateAppeal.actionId,
          sellerId: s.id,
          text: "Decided a year ago",
          status: "granted",
          createdAt: old,
          decidedAt: recent,
        },
        {
          actionId: oldAppeal.actionId,
          sellerId: s.id,
          text: "Decided long ago",
          status: "denied",
          createdAt: old,
          decidedAt: old,
        },
      ]);
    await db().insert(moderationActions).values({
      id: newId(),
      itemId: laterAction.id,
      action: "warn",
      reason: "A later action",
      createdAt: recent,
    });
    const oldSnap = newId();
    const newSnap = newId();
    await db()
      .insert(moderationSnapshots)
      .values([
        { listingId: oldSnap, title: "t", description: "d", reason: "r", removedAt: old },
        { listingId: newSnap, title: "t", description: "d", reason: "r", removedAt: recent },
      ]);

    const scope = systemScope("test: moderation retention");
    // [P5-14] The database refuses the worker what the purge skips, should the purge's own rule ever go wrong.
    for (const [what, kept] of Object.entries({
      young,
      open,
      holding,
      openAppeal,
      lateAppeal,
      laterAction,
    }))
      await expect(
        withScope(scope, (q) =>
          q.execute(sql`DELETE FROM moderation_items WHERE id = ${kept.id}::uuid`),
        ),
        what,
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    await purgeBatch(scope, "moderationItems", 1_000);
    await purgeBatch(scope, "moderationSnapshots", 1_000);
    const left = new Set(
      (
        await db()
          .select({ id: moderationItems.id })
          .from(moderationItems)
          .where(eq(moderationItems.targetId, s.id))
      ).map((r) => r.id),
    );
    expect(left.has(gone.id)).toBe(false);
    expect([young.id, open.id, holding.id].every((id) => left.has(id))).toBe(true);
    expect(left.has(openAppeal.id), "an appeal is open").toBe(true);
    expect(left.has(lateAppeal.id), "its appeal was decided a year ago").toBe(true);
    expect(left.has(laterAction.id), "it was acted on a year ago").toBe(true);
    expect(left.has(oldAppeal.id), "its appeal was decided over two years ago").toBe(false);
    expect(
      await db().select().from(moderationActions).where(eq(moderationActions.id, gone.actionId)),
    ).toHaveLength(0);
    const snaps = new Set(
      (await db().select({ id: moderationSnapshots.listingId }).from(moderationSnapshots)).map(
        (r) => r.id,
      ),
    );
    expect(snaps.has(oldSnap)).toBe(false);
    expect(snaps.has(newSnap)).toBe(true);
  });
});

describe("[P4-04] decision and appeal edges (D4, D5, D12; §4.2, §4.3)", () => {
  /** The shop ends a live offer (as `endOffer` leaves it: ended, with its end time). */
  const endOffer = (offerId: string) =>
    db().update(offers).set({ status: "ended", endedAt: new Date() }).where(eq(offers.id, offerId));

  /** An offer reported by a fresh customer: its open item. */
  async function reportedOffer() {
    const shop = await makeShop();
    const offerId = await makeOffer(shop.id);
    await reportContent(
      await customer(),
      {
        kind: "offer",
        targetId: offerId,
        reason: "misleading",
        details: null,
        turnstileToken: "t",
      },
      deps,
    );
    return { offerId, itemId: (await openItem("offer", offerId))!.id };
  }

  it("[P4-04] (P4-A close) warn or suspend on a listing still waiting for review is refused with the held message (C3)", async () => {
    const m = await moderator();
    const fresh = await seller(0);
    const first = await createListing(fresh.scope, form());
    const itemId = (await openItem("listing", first.listingId))!.id;
    for (const action of ["warn", "suspend"] as const) {
      expect(
        await refusal(() => decide(m, { itemId, action, reason: "Not allowed" })),
      ).toMatchObject({
        code: "VALIDATION",
        message: MODERATION_MESSAGES.held,
      });
    }
    expect((await listingRow(first.listingId)).status).toBe("pending_review");
    expect(await openItem("listing", first.listingId)).toMatchObject({ id: itemId });
  });

  it("an action that doesn't apply to the item is refused (approve an offer, remove a seller); the item stays open", async () => {
    const m = await moderator();
    const { itemId } = await reportedOffer();
    expect(await refusal(() => decide(m, { itemId, action: "approve" }))).toMatchObject({
      code: "VALIDATION",
      message: MODERATION_MESSAGES.invalid,
    });
    const s = await seller();
    const onSight = await transaction(m, (tx) =>
      openOnSight(m, { kind: "seller", sellerCode: s.code }, { tx, ip: "local" }),
    );
    expect(
      await refusal(() => decide(m, { itemId: onSight.itemId, action: "remove", reason: "Scams" })),
    ).toMatchObject({ code: "VALIDATION", message: MODERATION_MESSAGES.invalid });
    for (const id of [itemId, onSight.itemId]) {
      const [row] = await db().select().from(moderationItems).where(eq(moderationItems.id, id));
      expect(row!.status).toBe("open");
      expect(
        await db().select().from(moderationActions).where(eq(moderationActions.itemId, id)),
      ).toHaveLength(0);
    }
  });

  it("an offer already removed from Live offers after it was reported: the decision still stands, audited; the first removal's reason stays", async () => {
    const { offerId, itemId } = await reportedOffer();
    const m = await moderator();
    // Another moderator takes it down from the Live offers tab first (P3-06's path), with their own reason.
    const first = await moderator("owner");
    await transaction(first, (tx) =>
      removeOffer(first, { offerId, reason: "Misleading price shown", ip: "local" }, tx),
    );
    const out = await decide(m, { itemId, action: "remove", reason: "Misleading offer terms" });
    const [offer] = await db().select().from(offers).where(eq(offers.id, offerId));
    expect(offer).toMatchObject({ status: "removed", removedReason: "Misleading price shown" });
    const [item] = await db().select().from(moderationItems).where(eq(moderationItems.id, itemId));
    expect(item!.status).toBe("decided");
    const [row] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "moderation.decide"), eq(auditLogs.entityId, itemId)));
    expect(row!.meta).toMatchObject({ actionId: out.actionId, action: "remove", kind: "offer" });
  });

  /** The customer's claim of an offer (the guards off, as retention.test does: a bare claim row is all RLS needs). */
  async function claim(userId: string, shopId: string, offerId: string) {
    const m = await makeMembership(userId, shopId);
    await db().transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE offer_claims DISABLE TRIGGER offer_claims_insert_guard`);
      await tx.execute(sql`ALTER TABLE offer_claims DISABLE TRIGGER offer_claims_count`);
      await tx.insert(offerClaims).values({ offerId, shopId, membershipId: m.id, seq: 1 });
      await tx.execute(sql`ALTER TABLE offer_claims ENABLE TRIGGER offer_claims_count`);
      await tx.execute(sql`ALTER TABLE offer_claims ENABLE TRIGGER offer_claims_insert_guard`);
    });
  }
  const reportOffer = (scope: CustomerScope, offerId: string) =>
    reportContent(
      scope,
      {
        kind: "offer",
        targetId: offerId,
        reason: "misleading",
        details: null,
        turnstileToken: "t",
      },
      deps,
    );

  it("[P4-10] an offer the reporter can't see answers not found, whatever its state; no item, no place kept (P4-A close S4)", async () => {
    const shop = await makeShop();
    const reporter = await customer();
    const ended = await makeOffer(shop.id);
    await endOffer(ended);
    const others = await makeOffer(shop.id, { audience: "private" });
    const recipient = await makeUser();
    await makeCustomerProfile(recipient.id);
    const theirs = await makeMembership(recipient.id, shop.id);
    await db()
      .insert(privateOffers)
      .values({ offerId: others, membershipId: theirs.id, shopId: shop.id });
    const draft = await makeOffer(shop.id, { status: "draft" });
    const removed = await makeOffer(shop.id);
    await db()
      .update(offers)
      .set({ status: "removed", removedAt: new Date() })
      .where(eq(offers.id, removed));

    for (const offerId of [ended, others, draft, removed, newId()]) {
      expect(await refusal(() => reportOffer(reporter, offerId)), offerId).toMatchObject({
        code: "NOT_FOUND",
        message: MODERATION_MESSAGES.notFound,
      });
      expect(await openItem("offer", offerId)).toBeUndefined();
    }
    const keys = reportKeys(reporter.userId);
    expect(await counted(keys.hour)).toBe(0);
    expect(await counted(keys.day)).toBe(0);

    // The private offer's own recipient can report it.
    const own = mintCustomerScope({ userId: recipient.id });
    expect(await reportOffer(own, others)).toMatchObject({ repeat: false });
    expect(await openItem("offer", others)).toBeDefined();
  });

  it("reporting an offer that has ended is refused with the offer's words; no place is kept", async () => {
    const shop = await makeShop();
    const offerId = await makeOffer(shop.id);
    const reporter = await customer();
    // P4-10 (S4): the reporter can still see it: they claimed it before it ended.
    await claim(reporter.userId, shop.id, offerId);
    await endOffer(offerId);
    expect(
      await refusal(() =>
        reportContent(
          reporter,
          {
            kind: "offer",
            targetId: offerId,
            reason: "misleading",
            details: null,
            turnstileToken: "t",
          },
          deps,
        ),
      ),
    ).toMatchObject({ code: "CONFLICT", message: MODERATION_MESSAGES.offerEnded });
    const keys = reportKeys(reporter.userId);
    expect(await counted(keys.hour)).toBe(0);
    expect(await counted(keys.day)).toBe(0);
    expect(await openItem("offer", offerId)).toBeUndefined();
  });

  it("a suspension's appeal granted by another moderator lifts it: the seller sells again, their photos re-sync, the Market refreshes; a second decision is told it's decided", async () => {
    const s = await seller();
    const { listingId, itemId } = await reported(s);
    const photo = newId();
    await db()
      .insert(uploads)
      .values({
        id: photo,
        shopId: null,
        ownerUserId: s.id,
        requestedBy: s.id,
        purpose: "listing",
        contentType: "image/jpeg",
        size: 1000,
        status: "ready",
        expiresAt: new Date(Date.now() + 5 * 60_000),
        submittedAt: new Date(),
        etag: "etag",
        processedAt: new Date(),
        attachedAt: new Date(),
        variants: [
          { format: "webp", width: 640, height: 480, key: `listing-photos/${photo}/x-640.webp` },
        ],
      });
    await db().insert(listingPhotos).values({ listingId, uploadId: photo, position: 0 });
    const [actor, other] = [await moderator(), await moderator("owner")];
    const suspended = await decide(actor, { itemId, action: "suspend", reason: "Repeated scams" });
    expect(suspended.suspended).toBe(true);
    const syncsBefore = (await outboxRows("images", "listing-photos", photo)).length;

    const { appealId } = await appealDecision(s.scope, {
      actionId: suspended.actionId,
      text: "Those were not mine.",
    });
    const after: (() => unknown)[] = [];
    const bumpFeed = vi.fn(async () => {});
    const out = await transaction(other, (tx) =>
      decideAppeal(
        other,
        { appealId, grant: true, reason: null },
        { tx, ip: "local", afterCommit: (fn) => after.push(fn), bumpFeed },
      ),
    );
    for (const fn of after) await fn();
    expect(out).toMatchObject({ lifted: true, restored: false });
    expect(bumpFeed).toHaveBeenCalledTimes(1);
    expect(
      await db()
        .select()
        .from(marketplaceSuspensions)
        .where(eq(marketplaceSuspensions.userId, s.id)),
    ).toHaveLength(0);
    expect((await outboxRows("images", "listing-photos", photo)).length).toBeGreaterThan(
      syncsBefore,
    );
    expect((await loadSellStanding(s.scope)).suspension).toBeNull();
    const [row] = await db()
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, "moderation.appeal_decide"), eq(auditLogs.entityId, appealId)),
      );
    expect(row!.meta).toMatchObject({ granted: true, appealedAction: "suspend", lifted: true });

    const third = await moderator();
    expect(
      await refusal(() => decideAppealAs(third, appealId, false, "Changed my mind")),
    ).toMatchObject({ code: "CONFLICT", message: MODERATION_MESSAGES.alreadyDecided });
  });

  it("an appeal more than 30 days after the action is refused as expired, and its place is given back", async () => {
    const s = await seller();
    const [item] = await db()
      .insert(moderationItems)
      .values({
        kind: "listing",
        targetId: newId(),
        subjectUserId: s.id,
        source: "report",
        status: "decided",
        openedAt: new Date(Date.now() - 40 * DAY),
        slaDueAt: new Date(Date.now() - 38 * DAY),
        decidedAt: new Date(Date.now() - 31 * DAY),
      })
      .returning();
    const [old] = await db()
      .insert(moderationActions)
      .values({
        itemId: item!.id,
        action: "warn",
        reason: "Old warning",
        createdAt: new Date(Date.now() - 31 * DAY),
      })
      .returning();
    expect(
      await refusal(() =>
        appealDecision(s.scope, { actionId: old!.id, text: "Please look again" }),
      ),
    ).toMatchObject({ code: "CONFLICT", message: MODERATION_MESSAGES.appealExpired });
    const key = `${env().REDIS_KEY_PREFIX}appeals-day:${londonDay(new Date())}:${s.id}`;
    expect(await counted(key)).toBe(0);
    expect(
      await db().select().from(moderationAppeals).where(eq(moderationAppeals.actionId, old!.id)),
    ).toHaveLength(0);
  });
});
